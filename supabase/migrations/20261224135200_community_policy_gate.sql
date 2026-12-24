-- Staged access policy. No configuration is activated by applying this migration.
-- Requires 20261224133649_telegram_link_mvp.sql. No phone/SMS consent is inferred.
begin;
create table private_community.policy_versions (
  version text primary key check (version ~ '^[a-z0-9.-]{1,64}$'),
  approved_at timestamptz,
  document_sha256 text check (document_sha256 ~ '^[0-9a-f]{64}$'),
  check ((approved_at is null)=(document_sha256 is null))
);
create table private_community.policy_settings (
  singleton boolean primary key default true check (singleton),
  version text not null references private_community.policy_versions(version),
  enabled boolean not null default false
);
create table private_community.policy_acceptances (
  user_id uuid not null references auth.users(id) on delete cascade,
  version text not null references private_community.policy_versions(version),
  accepted_at timestamptz not null default statement_timestamp(),
  primary key(user_id,version)
);
insert into private_community.policy_versions(version) values('dsv-policy-2026-12-24.1');
insert into private_community.policy_settings(version) values('dsv-policy-2026-12-24.1');
alter table private_community.policy_versions enable row level security;
alter table private_community.policy_settings enable row level security;
alter table private_community.policy_acceptances enable row level security;
revoke all on private_community.policy_versions,private_community.policy_settings,private_community.policy_acceptances
  from public,anon,authenticated,service_role;

-- Once approved, a version identifies immutable document content. Updating text
-- requires a new version; it cannot silently reuse another user's acceptance.
create function private_community.policy_protect_approved_version() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if old.approved_at is not null and (new.version,new.approved_at,new.document_sha256) is distinct from
      (old.version,old.approved_at,old.document_sha256) then
    raise exception 'POLICY_VERSION_IMMUTABLE';
  end if;
  return new;
end $$;
create trigger policy_protect_approved_version before update on private_community.policy_versions
 for each row execute function private_community.policy_protect_approved_version();
revoke all on function private_community.policy_protect_approved_version() from public,anon,authenticated,service_role;

-- An absent singleton fails closed; the only disabled case is an explicit inactive row.
create function private_community.policy_enabled() returns boolean
language sql stable security definer set search_path='' as $$
  select coalesce((select enabled from private_community.policy_settings where singleton),true);
$$;
create function private_community.policy_terms_allowed(p_actor uuid) returns boolean
language sql stable security definer set search_path='' as $$
  select not private_community.policy_enabled() or (
    private_community.telegram_eligible(p_actor) and
    exists(select 1 from private_community.policy_settings s
      join private_community.policy_versions v using(version)
      join private_community.policy_acceptances a using(version)
      where s.singleton and s.enabled and v.approved_at is not null and a.user_id=p_actor)
  );
$$;
create function private_community.policy_full_access(p_actor uuid) returns boolean
language sql stable security definer set search_path='' as $$
  select not private_community.policy_enabled() or (
    private_community.policy_terms_allowed(p_actor) and private_community.telegram_link_active(p_actor)
  );
$$;
create function private_community.policy_require_terms(p_actor uuid) returns void
language plpgsql stable security definer set search_path='' as $$
begin
  if private_community.policy_terms_allowed(p_actor) is not true then
    raise exception 'POLICY_REQUIRED';
  end if;
end $$;
create function private_community.policy_require_full_access(p_actor uuid) returns void
language plpgsql stable security definer set search_path='' as $$
begin
  perform private_community.policy_require_terms(p_actor);
  if private_community.policy_full_access(p_actor) is not true then
    raise exception 'TELEGRAM_REQUIRED';
  end if;
end $$;
create function private_community.policy_owner_profile() returns uuid
language sql stable security definer set search_path='' as $$
  select user_id from private_community.owner_profile_link where singleton;
$$;
revoke all on function private_community.policy_enabled(),private_community.policy_terms_allowed(uuid),
 private_community.policy_full_access(uuid),private_community.policy_require_terms(uuid),
 private_community.policy_require_full_access(uuid),private_community.policy_owner_profile()
 from public,anon,authenticated,service_role;

-- The same self-only projection is available to anon (null actor), which lets an
-- ordinary visitor know whether the game-entry UI is staged/active.
create function public.community_policy_status() returns jsonb
language sql stable security definer set search_path='' as $$
  select jsonb_build_object(
    'userId',auth.uid(),
    'enabled',private_community.policy_enabled(),
    'version',s.version,
    'acceptanceAvailable',coalesce(v.approved_at is not null and private_community.telegram_eligible(auth.uid()),false),
    'accepted',v.approved_at is not null and a.accepted_at is not null,
    'acceptedAt',case when v.approved_at is not null then a.accepted_at end,
    'telegramLinked',private_community.telegram_link_active(auth.uid()),
    'fullAccess',private_community.policy_full_access(auth.uid()))
  from (select 1) seed left join private_community.policy_settings s on s.singleton
    left join private_community.policy_versions v on v.version=s.version
    left join private_community.policy_acceptances a on a.version=s.version and a.user_id=auth.uid()
$$;
create function public.community_policy_accept(p_version text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare me uuid:=auth.uid(); active text;
begin
  if me is null or private_community.telegram_eligible(me) is not true then
    raise exception 'AUTH_REQUIRED';
  end if;
  -- Lock configuration against policy replacement during the acknowledgement.
  select s.version into active from private_community.policy_settings s
    join private_community.policy_versions v using(version)
    where s.singleton and s.enabled and v.approved_at is not null for share of s,v;
  if active is null or active is distinct from p_version then raise exception 'POLICY_VERSION_UNAVAILABLE'; end if;
  insert into private_community.policy_acceptances(user_id,version) values(me,active)
    on conflict(user_id,version) do nothing;
  return public.community_policy_status();
end $$;
revoke all on function public.community_policy_status(),public.community_policy_accept(text)
 from public,anon,authenticated,service_role;
grant execute on function public.community_policy_status() to anon,authenticated;
grant execute on function public.community_policy_accept(text) to authenticated;

-- Telegram replaces manual approval for public chat only; previous legend roles,
-- prior applications, phone settings and support permissions are not deleted.
create or replace function private_community.chat_access(p_user uuid) returns jsonb
language sql stable security definer set search_path='' as $$
  with rights as (
    select private_community.can_chat(p_user) as verified,
      exists(select 1 from private_community.legend_members where user_id=p_user) as legacy
  ), resolved as (
    select verified,legacy,verified and (legacy or private_community.has_permission(p_user,'chat.legend.read')) as can_read
    from rights
  )
  select case when private_community.policy_enabled() then jsonb_build_object(
    'verified',private_community.policy_full_access(p_user),
    'application',case when private_community.policy_full_access(p_user) then 'approved' end,
    'legend',can_read,
    'legend_write',can_read and private_community.policy_terms_allowed(p_user)
      and (legacy or private_community.has_permission(p_user,'chat.legend.write')),
    'policyEnabled',true
  ) else jsonb_build_object(
    'verified',verified,
    'application',(select status from public.chat_applications where user_id=p_user),
    'legend',can_read,
    'legend_write',can_read and (legacy or private_community.has_permission(p_user,'chat.legend.write'))
  ) end from resolved
$$;
create or replace function public.community_account_can_participate() returns boolean
language sql stable security definer set search_path='' as $$
  select case when private_community.policy_enabled() then private_community.policy_full_access(auth.uid())
       else private_community.can_chat(auth.uid()) end
$$;
-- The old owner sign-in is verified by the Edge route before it calls this RPC.
-- The linked Supabase owner profile must satisfy public chat conditions too.
create function public.community_policy_owner_chat_access() returns jsonb
language sql stable security definer set search_path='' as $$
  select case when private_community.policy_enabled() then jsonb_build_object(
    'verified',private_community.policy_full_access(private_community.policy_owner_profile()),
    'application',case when private_community.policy_full_access(private_community.policy_owner_profile()) then 'approved' end,
    'legend',true,'legend_write',private_community.policy_terms_allowed(private_community.policy_owner_profile()),
    'policyEnabled',true
  ) else jsonb_build_object('verified',true,'application','approved','legend',true,'legend_write',true) end
$$;
revoke all on function public.community_policy_owner_chat_access() from public,anon,authenticated,service_role;
grant execute on function public.community_policy_owner_chat_access() to service_role;

-- Preserve the installed implementation while making the guarded signature the only callable entry.
alter function public.friends_mvp(text,text,uuid,text,text) rename to policy_legacy_friends_mvp;
alter function public.policy_legacy_friends_mvp(text,text,uuid,text,text) set schema private_community;
revoke all on function private_community.policy_legacy_friends_mvp(text,text,uuid,text,text) from public,anon,authenticated,service_role;
create function public.friends_mvp(operation text, handle text default null, target uuid default null, decision text default null, game_id text default null) returns jsonb
language plpgsql security definer set search_path='' as $$
begin
  -- Read existing connections and remove/decline safely even if participation is restricted.
  if operation='invite' or (operation='answer' and decision is distinct from 'decline') then
    perform private_community.policy_require_full_access(auth.uid());
  elsif operation in ('friends','requests','invites','remove') or
        (operation in ('respond','answer') and decision='decline') then null;
  else perform private_community.policy_require_terms(auth.uid());
  end if;
  return private_community.policy_legacy_friends_mvp(operation,handle,target,decision,game_id);
end $$;
revoke all on function public.friends_mvp(text,text,uuid,text,text) from public,anon,authenticated,service_role;
grant execute on function public.friends_mvp(text,text,uuid,text,text) to authenticated;

-- Preserve the installed implementation while making the guarded signature the only callable entry.
alter function public.friend_room(uuid) rename to policy_legacy_friend_room;
alter function public.policy_legacy_friend_room(uuid) set schema private_community;
revoke all on function private_community.policy_legacy_friend_room(uuid) from public,anon,authenticated,service_role;
create function public.friend_room(p_invite_id uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
begin
  perform private_community.policy_require_full_access(auth.uid());
  return private_community.policy_legacy_friend_room(p_invite_id);
end $$;
revoke all on function public.friend_room(uuid) from public,anon,authenticated,service_role;
grant execute on function public.friend_room(uuid) to authenticated;

-- Preserve the installed implementation while making the guarded signature the only callable entry.
alter function public.play_friend_move(uuid,integer,integer) rename to policy_legacy_play_friend_move;
alter function public.policy_legacy_play_friend_move(uuid,integer,integer) set schema private_community;
revoke all on function private_community.policy_legacy_play_friend_move(uuid,integer,integer) from public,anon,authenticated,service_role;
create function public.play_friend_move(p_invite_id uuid,p_cell integer,p_revision integer) returns jsonb
language plpgsql security definer set search_path='' as $$
begin
  perform private_community.policy_require_full_access(auth.uid());
  return private_community.policy_legacy_play_friend_move(p_invite_id,p_cell,p_revision);
end $$;
revoke all on function public.play_friend_move(uuid,integer,integer) from public,anon,authenticated,service_role;
grant execute on function public.play_friend_move(uuid,integer,integer) to authenticated;

-- Preserve the installed implementation while making the guarded signature the only callable entry.
alter function public.game_room(text,text,uuid,uuid,text,uuid) rename to policy_legacy_game_room;
alter function public.policy_legacy_game_room(text,text,uuid,uuid,text,uuid) set schema private_community;
revoke all on function private_community.policy_legacy_game_room(text,text,uuid,uuid,text,uuid) from public,anon,authenticated,service_role;
create function public.game_room(p_action text,p_game text,p_room uuid default null,p_peer uuid default null,p_code text default null,p_request uuid default null) returns jsonb
language plpgsql security definer set search_path='' as $$
begin
  perform private_community.policy_require_full_access(auth.uid());
  return private_community.policy_legacy_game_room(p_action,p_game,p_room,p_peer,p_code,p_request);
end $$;
revoke all on function public.game_room(text,text,uuid,uuid,text,uuid) from public,anon,authenticated,service_role;
grant execute on function public.game_room(text,text,uuid,uuid,text,uuid) to authenticated;

-- Preserve the installed implementation while making the guarded signature the only callable entry.
alter function public.battleship(text,uuid,uuid,uuid,int,jsonb,int,int) rename to policy_legacy_battleship;
alter function public.policy_legacy_battleship(text,uuid,uuid,uuid,int,jsonb,int,int) set schema private_community;
revoke all on function private_community.policy_legacy_battleship(text,uuid,uuid,uuid,int,jsonb,int,int) from public,anon,authenticated,service_role;
create function public.battleship(p_action text,p_room uuid default null,p_peer uuid default null,p_request uuid default null,p_revision int default null,p_fleet jsonb default null,p_x int default null,p_y int default null) returns jsonb
language plpgsql security definer set search_path='' as $$
begin
  perform private_community.policy_require_full_access(auth.uid());
  return private_community.policy_legacy_battleship(p_action,p_room,p_peer,p_request,p_revision,p_fleet,p_x,p_y);
end $$;
revoke all on function public.battleship(text,uuid,uuid,uuid,int,jsonb,int,int) from public,anon,authenticated,service_role;
grant execute on function public.battleship(text,uuid,uuid,uuid,int,jsonb,int,int) to authenticated;

-- Preserve the installed implementation while making the guarded signature the only callable entry.
alter function public.pixel_place(uuid,int,int,int,uuid) rename to policy_legacy_pixel_place;
alter function public.policy_legacy_pixel_place(uuid,int,int,int,uuid) set schema private_community;
revoke all on function private_community.policy_legacy_pixel_place(uuid,int,int,int,uuid) from public,anon,authenticated,service_role;
create function public.pixel_place(p_event uuid,p_x int,p_y int,p_color int,p_request uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
begin
  perform private_community.policy_require_full_access(auth.uid());
  return private_community.policy_legacy_pixel_place(p_event,p_x,p_y,p_color,p_request);
end $$;
revoke all on function public.pixel_place(uuid,int,int,int,uuid) from public,anon,authenticated,service_role;
grant execute on function public.pixel_place(uuid,int,int,int,uuid) to authenticated;

-- Preserve the installed implementation while making the guarded signature the only callable entry.
alter function public.chess_room(text,text,uuid,uuid,jsonb,uuid,text) rename to policy_legacy_chess_room;
alter function public.policy_legacy_chess_room(text,text,uuid,uuid,jsonb,uuid,text) set schema private_community;
revoke all on function private_community.policy_legacy_chess_room(text,text,uuid,uuid,jsonb,uuid,text) from public,anon,authenticated,service_role;
create function public.chess_room(p_action text,p_game text,p_room uuid default null,p_peer uuid default null,p_code jsonb default null,p_request uuid default null,p_control text default null) returns jsonb
language plpgsql security definer set search_path='' as $$
begin
  perform private_community.policy_require_full_access(auth.uid());
  return private_community.policy_legacy_chess_room(p_action,p_game,p_room,p_peer,p_code,p_request,p_control);
end $$;
revoke all on function public.chess_room(text,text,uuid,uuid,jsonb,uuid,text) from public,anon,authenticated,service_role;
grant execute on function public.chess_room(text,text,uuid,uuid,jsonb,uuid,text) to authenticated;

-- Preserve the installed implementation while making the guarded signature the only callable entry.
alter function public.chess_server_read(uuid,uuid) rename to policy_legacy_chess_server_read;
alter function public.policy_legacy_chess_server_read(uuid,uuid) set schema private_community;
revoke all on function private_community.policy_legacy_chess_server_read(uuid,uuid) from public,anon,authenticated,service_role;
create function public.chess_server_read(p_match uuid,p_actor uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
begin
  perform private_community.policy_require_full_access(p_actor);
  return private_community.policy_legacy_chess_server_read(p_match,p_actor);
end $$;
revoke all on function public.chess_server_read(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.chess_server_read(uuid,uuid) to service_role;

-- Preserve the installed implementation while making the guarded signature the only callable entry.
alter function public.chess_server_commit(uuid,uuid,integer,jsonb) rename to policy_legacy_chess_server_commit;
alter function public.policy_legacy_chess_server_commit(uuid,uuid,integer,jsonb) set schema private_community;
revoke all on function private_community.policy_legacy_chess_server_commit(uuid,uuid,integer,jsonb) from public,anon,authenticated,service_role;
create function public.chess_server_commit(p_match uuid,p_actor uuid,p_revision integer,p_next jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
begin
  perform private_community.policy_require_full_access(p_actor);
  return private_community.policy_legacy_chess_server_commit(p_match,p_actor,p_revision,p_next);
end $$;
revoke all on function public.chess_server_commit(uuid,uuid,integer,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.chess_server_commit(uuid,uuid,integer,jsonb) to service_role;

alter function public.save_button_batch(text,integer,uuid) rename to policy_legacy_save_button_batch;
alter function public.policy_legacy_save_button_batch(text,integer,uuid) set schema private_community;
revoke all on function private_community.policy_legacy_save_button_batch(text,integer,uuid) from public,anon,authenticated,service_role;
create function public.save_button_batch(batch_id text, clicks integer, expected_player uuid) returns void
language plpgsql security definer set search_path='' as $$
begin
  perform private_community.policy_require_full_access(auth.uid());
  perform private_community.policy_legacy_save_button_batch(batch_id,clicks,expected_player);
end $$;
revoke all on function public.save_button_batch(text,integer,uuid) from public,anon,authenticated,service_role;
grant execute on function public.save_button_batch(text,integer,uuid) to authenticated;

-- Preserve the installed implementation while making the guarded signature the only callable entry.
alter function public.submit_post_comment(uuid,text,text,boolean) rename to policy_legacy_submit_post_comment;
alter function public.policy_legacy_submit_post_comment(uuid,text,text,boolean) set schema private_community;
revoke all on function private_community.policy_legacy_submit_post_comment(uuid,text,text,boolean) from public,anon,authenticated,service_role;
create function public.submit_post_comment(target_post uuid,author_name text,comment_body text,queued boolean) returns text
language plpgsql security definer set search_path='' as $$
begin
  if private_community.policy_enabled() then return 'policy_required'; end if;
  return private_community.policy_legacy_submit_post_comment(target_post,author_name,comment_body,queued);
end $$;
revoke all on function public.submit_post_comment(uuid,text,text,boolean) from public,anon,authenticated,service_role;
grant execute on function public.submit_post_comment(uuid,text,text,boolean) to service_role;

-- Preserve the installed implementation while making the guarded signature the only callable entry.
alter function public.submit_profile_comment(uuid,uuid,text,text,boolean) rename to policy_legacy_submit_profile_comment;
alter function public.policy_legacy_submit_profile_comment(uuid,uuid,text,text,boolean) set schema private_community;
revoke all on function private_community.policy_legacy_submit_profile_comment(uuid,uuid,text,text,boolean) from public,anon,authenticated,service_role;
create function public.submit_profile_comment(target_post uuid,account_id uuid,expected_name text,comment_body text,queued boolean) returns text
language plpgsql security definer set search_path='' as $$
begin
  if private_community.policy_terms_allowed(account_id) is not true then return 'policy_required'; end if;
  return private_community.policy_legacy_submit_profile_comment(target_post,account_id,expected_name,comment_body,queued);
end $$;
revoke all on function public.submit_profile_comment(uuid,uuid,text,text,boolean) from public,anon,authenticated,service_role;
grant execute on function public.submit_profile_comment(uuid,uuid,text,text,boolean) to service_role;

-- Preserve the installed implementation while making the guarded signature the only callable entry.
alter function public.submit_community_chat_application(uuid) rename to policy_legacy_submit_community_chat_application;
alter function public.policy_legacy_submit_community_chat_application(uuid) set schema private_community;
revoke all on function private_community.policy_legacy_submit_community_chat_application(uuid) from public,anon,authenticated,service_role;
create function public.submit_community_chat_application(account_id uuid) returns boolean
language plpgsql security definer set search_path='' as $$
begin
  if private_community.policy_enabled() then return false; end if;
  return private_community.policy_legacy_submit_community_chat_application(account_id);
end $$;
revoke all on function public.submit_community_chat_application(uuid) from public,anon,authenticated,service_role;
grant execute on function public.submit_community_chat_application(uuid) to service_role;

-- Preserve the installed implementation while making the guarded signature the only callable entry.
alter function public.admin_command(uuid,text,text,text,jsonb) rename to policy_legacy_admin_command;
alter function public.policy_legacy_admin_command(uuid,text,text,text,jsonb) set schema private_community;
revoke all on function private_community.policy_legacy_admin_command(uuid,text,text,text,jsonb) from public,anon,authenticated,service_role;
create function public.admin_command(k uuid,actor text,kind text,op text,args jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
begin
  -- Moderation, account recovery and archiving remain available.
  if private_community.policy_enabled() and op in ('post.saved','post.published','post.restored','post.photo.requested') then
    if kind='firebase_owner' then
      perform private_community.policy_require_terms(private_community.policy_owner_profile());
    else
      perform private_community.policy_require_terms(actor::uuid);
    end if;
  end if;
  return private_community.policy_legacy_admin_command(k,actor,kind,op,args);
end $$;
revoke all on function public.admin_command(uuid,text,text,text,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.admin_command(uuid,text,text,text,jsonb) to service_role;

create or replace function public.send_community_chat_entry(account_id uuid,as_owner boolean,room text,message text,p_reply uuid)
returns boolean language plpgsql security definer set search_path='' as $$
declare
  profile public.community_profiles%rowtype;
  access_info jsonb;
  entry_id uuid;
begin
  if room is null or room not in ('public','legend') or message is null or
     char_length(btrim(message)) not between 1 and 2000 then return false; end if;
  if as_owner is true then
    if room='public' then
      if private_community.policy_full_access(private_community.policy_owner_profile()) is not true then return false; end if;
    elsif private_community.policy_terms_allowed(private_community.policy_owner_profile()) is not true then return false;
    end if;
    profile.display_name:='Драгош'; profile.username:='dragos'; profile.avatar:='👑'; account_id:=null;
  else
    access_info:=private_community.chat_access(account_id);
    if room='public' and (access_info->>'verified')::boolean is not true then return false; end if;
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
revoke all on function public.send_community_chat_entry(uuid,boolean,text,text,uuid) from public,anon,authenticated,service_role;
grant execute on function public.send_community_chat_entry(uuid,boolean,text,text,uuid) to service_role;

commit;
