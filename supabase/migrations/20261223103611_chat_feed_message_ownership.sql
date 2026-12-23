-- Same arguments, room ACL and ordering. Add a private viewer-relative boolean,
-- never an author UUID. Verified actor arguments come only from the service.
begin;
drop function public.read_community_chat_feed(uuid,boolean,text);
create function public.read_community_chat_feed(account_id uuid,as_owner boolean,room text)
returns table(id uuid,body text,created_at timestamptz,author_name text,author_username text,author_avatar text,
  owner_message boolean,reply_to uuid,reply_name text,reply_for_me boolean,mentions_me boolean,is_mine boolean)
language plpgsql stable security definer set search_path='' as $$
declare
  viewer uuid := account_id;
  viewer_is_owner boolean := as_owner is true;
begin
  if room is null or room not in ('public','legend') then return; end if;
  if as_owner is true then
    select l.user_id into viewer from private_community.owner_profile_link l;
  elsif account_id is null or (room='legend' and
    (private_community.chat_access(account_id)->>'legend')::boolean is not true) then
    return;
  end if;
  if not viewer_is_owner then
    viewer_is_owner := public.profile_is_site_owner(viewer);
  end if;
  if room='public' then
    return query
      select m.id,m.body,m.created_at,m.author_name,m.author_username,m.author_avatar,m.owner_message,
        parent.id,parent.author_name,
        coalesce((parent.owner_message and viewer_is_owner) or parent.author_id=viewer,false),
        exists(select 1 from private_community.chat_mentions x where x.public_message=m.id and x.recipient=viewer),
        coalesce((m.owner_message and viewer_is_owner) or m.author_id=viewer,false)
      from public.public_chat_messages m left join public.public_chat_messages parent on parent.id=m.reply_to
      order by m.created_at desc,m.id desc limit 50;
  else
    return query
      select m.id,m.body,m.created_at,m.author_name,m.author_username,m.author_avatar,m.owner_message,
        parent.id,parent.author_name,
        coalesce((parent.owner_message and viewer_is_owner) or parent.author_id=viewer,false),
        exists(select 1 from private_community.chat_mentions x where x.legend_message=m.id and x.recipient=viewer),
        coalesce((m.owner_message and viewer_is_owner) or m.author_id=viewer,false)
      from private_community.legend_messages m left join private_community.legend_messages parent on parent.id=m.reply_to
      order by m.created_at desc,m.id desc limit 50;
  end if;
end $$;
revoke all on function public.read_community_chat_feed(uuid,boolean,text) from public,anon,authenticated;
grant execute on function public.read_community_chat_feed(uuid,boolean,text) to service_role;
commit;
