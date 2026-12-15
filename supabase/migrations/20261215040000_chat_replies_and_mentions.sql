-- Additive. Anonymous reads retain the existing public projection plus the parent message ID.
begin;
alter table public.public_chat_messages add column reply_to uuid
  references public.public_chat_messages(id) on delete set null;
alter table private_community.legend_messages add column reply_to uuid
  references private_community.legend_messages(id) on delete set null;
create index public_chat_parent on public.public_chat_messages(reply_to) where reply_to is not null;
create index legend_chat_parent on private_community.legend_messages(reply_to) where reply_to is not null;
grant select(reply_to) on public.public_chat_messages to anon,authenticated;

-- Never put profile UUIDs into a browser-readable message column.
create table private_community.chat_mentions (
  recipient uuid not null references public.community_profiles(user_id) on delete cascade,
  public_message uuid references public.public_chat_messages(id) on delete cascade,
  legend_message uuid references private_community.legend_messages(id) on delete cascade,
  check (num_nonnulls(public_message,legend_message)=1)
);
create unique index chat_mentions_public on private_community.chat_mentions(public_message,recipient)
  where public_message is not null;
create unique index chat_mentions_legend on private_community.chat_mentions(legend_message,recipient)
  where legend_message is not null;
create index chat_mentions_recipient on private_community.chat_mentions(recipient);
alter table private_community.chat_mentions enable row level security;
revoke all on private_community.chat_mentions from public,anon,authenticated,service_role;

-- One rule for the access panel, sending, and visibility of closed-room replies.
create function private_community.chat_access(p_user uuid) returns jsonb
language sql stable security definer set search_path='' as $$
  with rights as (
    select private_community.can_chat(p_user) as verified,
      exists(select 1 from private_community.legend_members where user_id=p_user) as legacy
  ), resolved as (
    select verified,legacy,verified and (legacy or private_community.has_permission(p_user,'chat.legend.read')) as can_read
    from rights
  )
  select jsonb_build_object(
    'verified',verified,
    'application',(select status from public.chat_applications where user_id=p_user),
    'legend',can_read,
    'legend_write',can_read and (legacy or private_community.has_permission(p_user,'chat.legend.write'))
  ) from resolved
$$;
revoke all on function private_community.chat_access(uuid) from public,anon,authenticated;
grant execute on function private_community.chat_access(uuid) to service_role;
create or replace function public.community_chat_permissions(account_id uuid)
returns jsonb language sql stable security invoker set search_path='' as $$
  select private_community.chat_access(account_id)
  where account_id=(select auth.uid()) or current_user='service_role'
$$;
revoke all on function public.community_chat_permissions(uuid) from public,anon,authenticated;
grant execute on function public.community_chat_permissions(uuid) to service_role;

-- Only site-posts supplies the verified principal. No caller-supplied author or recipient.
create function public.send_community_chat_entry(account_id uuid,as_owner boolean,room text,message text,p_reply uuid)
returns boolean language plpgsql security definer set search_path='' as $$
declare
  profile public.community_profiles%rowtype;
  access_info jsonb;
  entry_id uuid;
begin
  if room is null or room not in ('public','legend') or message is null or
     char_length(btrim(message)) not between 1 and 2000 then return false; end if;
  if as_owner is true then
    profile.display_name:='Драгош'; profile.username:='dragos'; profile.avatar:='👑'; account_id:=null;
  else
    access_info:=private_community.chat_access(account_id);
    if (access_info->>'verified')::boolean is not true then return false; end if;
    if room='legend' and (access_info->>'legend_write')::boolean is not true then return false; end if;
    if room='public' and (access_info->>'application') is distinct from 'approved' then return false; end if;
    select * into profile from public.community_profiles where user_id=account_id;
    if not found then return false; end if;
  end if;
  if room='public' then
    if p_reply is not null then
      perform 1 from public.public_chat_messages where id=p_reply for key share;
      if not found then return false; end if;
    end if;
    insert into public.public_chat_messages(author_id,body,author_name,author_username,author_avatar,owner_message,reply_to)
      values(account_id,btrim(message),profile.display_name,profile.username,profile.avatar,as_owner is true,p_reply)
      returning id into entry_id;
  else
    if p_reply is not null then
      perform 1 from private_community.legend_messages where id=p_reply for key share;
      if not found then return false; end if;
    end if;
    insert into private_community.legend_messages(author_id,body,author_name,author_username,author_avatar,owner_message,reply_to)
      values(account_id,btrim(message),profile.display_name,profile.username,profile.avatar,as_owner is true,p_reply)
      returning id into entry_id;
  end if;

  -- Resolve the first eight distinct handles once. Keep the user's original text unchanged.
  insert into private_community.chat_mentions(recipient,public_message,legend_message)
    select p.user_id,case when room='public' then entry_id end,case when room='legend' then entry_id end
    from (
      select lower(captures[2]) as handle
      from regexp_matches(message,'(^|[^[:alnum:]_.@])@([a-z0-9_]{3,24})(?![[:alnum:]_])','gi')
           with ordinality as hits(captures,n)
      group by lower(captures[2]) order by min(n) limit 8
    ) handles join public.community_profiles p on p.username=handles.handle;
  return true;
end $$;
-- Older Edge clients use the same checks, with no parent.
create or replace function public.send_community_chat(account_id uuid,as_owner boolean,room text,message text)
returns boolean language sql security invoker set search_path='' as $$
  select public.send_community_chat_entry(account_id,as_owner,room,message,null)
$$;

create function public.read_community_chat_feed(account_id uuid,as_owner boolean,room text)
returns table(id uuid,body text,created_at timestamptz,author_name text,author_username text,author_avatar text,
  owner_message boolean,reply_to uuid,reply_name text,reply_for_me boolean,mentions_me boolean)
language plpgsql stable security definer set search_path='' as $$
declare
  viewer uuid := account_id;
begin
  if room is null or room not in ('public','legend') then return; end if;
  if as_owner is true then
    select l.user_id into viewer from private_community.owner_profile_link l;
  elsif account_id is null or (room='legend' and
    (private_community.chat_access(account_id)->>'legend')::boolean is not true) then
    return;
  end if;
  if room='public' then
    return query
      select m.id,m.body,m.created_at,m.author_name,m.author_username,m.author_avatar,m.owner_message,
        parent.id,parent.author_name,
        coalesce((parent.owner_message and as_owner is true) or parent.author_id=viewer,false),
        exists(select 1 from private_community.chat_mentions x where x.public_message=m.id and x.recipient=viewer)
      from public.public_chat_messages m left join public.public_chat_messages parent on parent.id=m.reply_to
      order by m.created_at desc,m.id desc limit 50;
  else
    return query
      select m.id,m.body,m.created_at,m.author_name,m.author_username,m.author_avatar,m.owner_message,
        parent.id,parent.author_name,
        coalesce((parent.owner_message and as_owner is true) or parent.author_id=viewer,false),
        exists(select 1 from private_community.chat_mentions x where x.legend_message=m.id and x.recipient=viewer)
      from private_community.legend_messages m left join private_community.legend_messages parent on parent.id=m.reply_to
      order by m.created_at desc,m.id desc limit 50;
  end if;
end $$;

revoke all on function public.send_community_chat_entry(uuid,boolean,text,text,uuid),
  public.send_community_chat(uuid,boolean,text,text),public.read_community_chat_feed(uuid,boolean,text)
  from public,anon,authenticated;
grant execute on function public.send_community_chat_entry(uuid,boolean,text,text,uuid),
  public.send_community_chat(uuid,boolean,text,text),public.read_community_chat_feed(uuid,boolean,text)
  to service_role;
commit;
