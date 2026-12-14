-- Offline PGlite fixture only. Source b981b5b:preview/community-baseline.sql. Never deploy.
-- Only for the account preview before stage 3. Preserve existing profiles and policies.
create schema private_community;
revoke all on schema private_community from public,anon,authenticated;
grant usage on schema private_community to service_role;
create type public.chat_application_status as enum ('pending','approved','rejected','revoked');
create type public.post_comment_status as enum ('pending','approved','rejected');
create table private_community.account_manual_approvals (user_id uuid not null, approved_at timestamp with time zone default now() not null);
alter table private_community.account_manual_approvals enable row level security;
revoke all on private_community.account_manual_approvals from public,anon,authenticated;
grant select,insert,update,delete on private_community.account_manual_approvals to service_role;
create table private_community.account_phone_verifications (user_id uuid not null, phone_e164 text not null, verified_at timestamp with time zone default now() not null);
alter table private_community.account_phone_verifications enable row level security;
revoke all on private_community.account_phone_verifications from public,anon,authenticated;
grant select,insert,update,delete on private_community.account_phone_verifications to service_role;
create table private_community.legend_members (user_id uuid not null, granted_at timestamp with time zone default now() not null);
alter table private_community.legend_members enable row level security;
revoke all on private_community.legend_members from public,anon,authenticated;
grant select,insert,update,delete on private_community.legend_members to service_role;
create table private_community.legend_messages (id uuid default gen_random_uuid() not null, author_id uuid, body text not null, created_at timestamp with time zone default now() not null, author_name text default 'Участник'::text not null, author_username text, author_avatar text default '🐾'::text not null, owner_message boolean default false not null);
alter table private_community.legend_messages enable row level security;
revoke all on private_community.legend_messages from public,anon,authenticated;
grant select,insert,update,delete on private_community.legend_messages to service_role;
create table public.chat_applications (user_id uuid not null, status chat_application_status default 'pending'::chat_application_status not null, requested_at timestamp with time zone default now() not null);
alter table public.chat_applications enable row level security;
revoke all on public.chat_applications from public,anon,authenticated;
grant select,insert,update,delete on public.chat_applications to service_role;
create table public.post_comments (id uuid default gen_random_uuid() not null, post_id uuid not null, display_name text not null, body text not null, status post_comment_status default 'pending'::post_comment_status not null, created_at timestamp with time zone default now() not null);
alter table public.post_comments enable row level security;
revoke all on public.post_comments from public,anon,authenticated;
grant select,insert,update,delete on public.post_comments to service_role;
create table public.post_photos (post_id uuid not null, "position" integer not null, cloudinary_public_id text not null, alt_text text default ''::text not null);
alter table public.post_photos enable row level security;
revoke all on public.post_photos from public,anon,authenticated;
grant select,insert,update,delete on public.post_photos to service_role;
create table public.posts (id uuid default gen_random_uuid() not null, title text not null, body text not null, created_at timestamp with time zone default now() not null, published_at timestamp with time zone, archived_at timestamp with time zone);
alter table public.posts enable row level security;
revoke all on public.posts from public,anon,authenticated;
grant select,insert,update,delete on public.posts to service_role;
create table public.public_chat_messages (id uuid default gen_random_uuid() not null, author_id uuid default auth.uid(), body text not null, created_at timestamp with time zone default now() not null, author_name text default 'Участник'::text not null, author_username text, author_avatar text default '🐾'::text not null, owner_message boolean default false not null);
alter table public.public_chat_messages enable row level security;
revoke all on public.public_chat_messages from public,anon,authenticated;
grant select,insert,update,delete on public.public_chat_messages to service_role;
alter table public.posts add constraint posts_title_check CHECK (((length(btrim(title)) >= 1) AND (length(btrim(title)) <= 200)));
alter table public.posts add constraint posts_body_check CHECK (((length(btrim(body)) >= 1) AND (length(btrim(body)) <= 20000)));
alter table public.posts add constraint posts_check CHECK (((archived_at IS NULL) OR ((published_at IS NOT NULL) AND (archived_at >= published_at))));
alter table public.posts add constraint posts_pkey PRIMARY KEY (id);
alter table public.post_photos add constraint post_photos_position_check CHECK (("position" >= 0));
alter table public.post_photos add constraint post_photos_cloudinary_public_id_check CHECK (((length(btrim(cloudinary_public_id)) >= 1) AND (length(btrim(cloudinary_public_id)) <= 255)));
alter table public.post_photos add constraint post_photos_alt_text_check CHECK ((length(alt_text) <= 300));
alter table public.post_photos add constraint post_photos_pkey PRIMARY KEY (post_id, "position");
alter table private_community.account_phone_verifications add constraint account_phone_verifications_pkey PRIMARY KEY (user_id);
alter table public.chat_applications add constraint chat_applications_pkey PRIMARY KEY (user_id);
alter table public.public_chat_messages add constraint public_chat_messages_body_check CHECK (((char_length(btrim(body)) >= 1) AND (char_length(btrim(body)) <= 2000)));
alter table public.public_chat_messages add constraint public_chat_messages_pkey PRIMARY KEY (id);
alter table private_community.legend_members add constraint legend_members_pkey PRIMARY KEY (user_id);
alter table private_community.legend_messages add constraint legend_messages_body_check CHECK (((char_length(btrim(body)) >= 1) AND (char_length(btrim(body)) <= 2000)));
alter table private_community.legend_messages add constraint legend_messages_pkey PRIMARY KEY (id);
alter table private_community.account_manual_approvals add constraint account_manual_approvals_pkey PRIMARY KEY (user_id);
alter table public.post_comments add constraint post_comments_display_name_check CHECK (((char_length(btrim(display_name)) >= 1) AND (char_length(btrim(display_name)) <= 80)));
alter table public.post_comments add constraint post_comments_body_check CHECK (((char_length(btrim(body)) >= 1) AND (char_length(btrim(body)) <= 2000)));
alter table public.post_comments add constraint post_comments_pkey PRIMARY KEY (id);
alter table private_community.account_phone_verifications add constraint account_phone_verifications_phone_e164_check CHECK ((phone_e164 ~ '^\+[1-9][0-9]{1,14}$'::text));
alter table public.post_photos add constraint post_photos_post_id_fkey FOREIGN KEY (post_id) REFERENCES posts(id) ON DELETE CASCADE;
alter table private_community.account_manual_approvals add constraint account_manual_approvals_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;
alter table public.chat_applications add constraint chat_applications_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;
alter table private_community.legend_members add constraint legend_members_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;
alter table public.post_comments add constraint post_comments_post_id_fkey FOREIGN KEY (post_id) REFERENCES posts(id) ON DELETE CASCADE;
alter table private_community.legend_messages add constraint legend_messages_author_id_fkey FOREIGN KEY (author_id) REFERENCES auth.users(id) ON DELETE SET NULL;
alter table public.public_chat_messages add constraint public_chat_messages_author_id_fkey FOREIGN KEY (author_id) REFERENCES auth.users(id) ON DELETE SET NULL;
alter table private_community.account_phone_verifications add constraint account_phone_verifications_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;
CREATE OR REPLACE FUNCTION private_community.can_chat(account_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
 select exists(select 1 from auth.users u where u.id=account_id
  and u.email_confirmed_at is not null and (u.banned_until is null or u.banned_until<=now())
  and (exists(select 1 from private_community.account_phone_verifications where user_id=account_id)
   or exists(select 1 from private_community.account_manual_approvals where user_id=account_id)));
$function$
;
revoke all on function private_community.can_chat(uuid) from public,anon,authenticated;
grant execute on function private_community.can_chat(uuid) to service_role;
CREATE OR REPLACE FUNCTION public.has_verified_community_phone()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select exists (
    select 1 from private_community.account_phone_verifications
    where user_id = (select auth.uid())
  );
$function$
;
revoke all on function has_verified_community_phone() from public,anon,authenticated;
grant execute on function has_verified_community_phone() to service_role;
CREATE OR REPLACE FUNCTION public.manage_community_chat_access(account_id uuid, change text)
 RETURNS boolean
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
begin
 if change in ('approve','reject','revoke') then
  update public.chat_applications set status=case change
    when 'approve' then 'approved'::public.chat_application_status
    when 'reject' then 'rejected'::public.chat_application_status
    else 'revoked'::public.chat_application_status end where user_id=account_id;
  return found;
 elsif change='legend-grant' then
  if not private_community.can_chat(account_id) then return false; end if;
  insert into private_community.legend_members(user_id) values(account_id) on conflict (user_id) do nothing;
  return true;
 elsif change='legend-revoke' then
  delete from private_community.legend_members where user_id=account_id;
  return found;
 end if;
 return false;
end $function$
;
revoke all on function manage_community_chat_access(uuid,text) from public,anon,authenticated;
grant execute on function manage_community_chat_access(uuid,text) to service_role;
CREATE OR REPLACE FUNCTION public.read_community_owner_profile(target_user uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
 select jsonb_build_object(
  'manual_approved', exists(select 1 from private_community.account_manual_approvals where user_id=target_user),
  'verified_phone', (select phone_e164 from private_community.account_phone_verifications where user_id=target_user),
  'username', (select username from public.community_profiles where user_id=target_user),
  'profile_name', (select display_name from public.community_profiles where user_id=target_user),
  'message_count', (select count(*) from public.public_chat_messages where author_id=target_user)
    + (select count(*) from private_community.legend_messages where author_id=target_user)
 );
$function$
;
revoke all on function read_community_owner_profile(uuid) from public,anon,authenticated;
grant execute on function read_community_owner_profile(uuid) to service_role;
CREATE OR REPLACE FUNCTION public.review_post_comment(comment_id uuid, approve boolean)
 RETURNS boolean
 LANGUAGE sql
 SET search_path TO ''
AS $function$
  with reviewed as (
    update public.post_comments
    set status = case when approve then 'approved'::public.post_comment_status else 'rejected'::public.post_comment_status end
    where id = comment_id and status = 'pending' and approve is not null
    returning id
  )
  select exists (select 1 from reviewed);
$function$
;
revoke all on function review_post_comment(uuid,boolean) from public,anon,authenticated;
grant execute on function review_post_comment(uuid,boolean) to service_role;
CREATE OR REPLACE FUNCTION public.set_community_manual_approval(target_user uuid, enabled boolean)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
begin
 if enabled is true then
  insert into private_community.account_manual_approvals(user_id) values(target_user) on conflict (user_id) do nothing;
 elsif enabled is false then
  delete from private_community.account_manual_approvals where user_id=target_user;
 end if;
end $function$
;
revoke all on function set_community_manual_approval(uuid,boolean) from public,anon,authenticated;
grant execute on function set_community_manual_approval(uuid,boolean) to service_role;
CREATE OR REPLACE FUNCTION public.submit_community_chat_application(account_id uuid)
 RETURNS boolean
 LANGUAGE sql
 SET search_path TO ''
AS $function$
 with created as (
  insert into public.chat_applications(user_id)
  select account_id where private_community.can_chat(account_id)
    and exists(select 1 from public.community_profiles where user_id=account_id)
  on conflict (user_id) do nothing returning user_id
 )
 select exists(select 1 from created);
$function$
;
revoke all on function submit_community_chat_application(uuid) from public,anon,authenticated;
grant execute on function submit_community_chat_application(uuid) to service_role;
CREATE OR REPLACE FUNCTION public.submit_post_comment(target_post uuid, author_name text, comment_body text, queued boolean)
 RETURNS text
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
begin
  perform 1 from public.posts where id = target_post and published_at <= now() and archived_at is null for share;
  if not found then return 'not_found'; end if;
  perform pg_advisory_xact_lock(hashtextextended('site-post-comments', 0));
  if (select count(*) from public.post_comments where created_at >= now() - interval '1 minute') >= 90
     or (select count(*) from public.post_comments where post_id = target_post and created_at >= now() - interval '1 minute') >= 25
  then return 'rate_limited'; end if;
  insert into public.post_comments(post_id, display_name, body, status)
    values (target_post, btrim(author_name), btrim(comment_body),
      case when queued is false then 'approved'::public.post_comment_status else 'pending'::public.post_comment_status end);
  return case when queued is false then 'approved' else 'pending' end;
end;
$function$
;
revoke all on function submit_post_comment(uuid,text,text,boolean) from public,anon,authenticated;
grant execute on function submit_post_comment(uuid,text,text,boolean) to service_role;
grant select(display_name,post_id,created_at,body,id) on public.post_comments to anon,authenticated;
grant select(cloudinary_public_id,alt_text,post_id,position) on public.post_photos to anon,authenticated;
grant select(created_at,published_at,id,title,body,archived_at) on public.posts to anon,authenticated;
grant select(owner_message,id,author_username,author_name,author_avatar,created_at,body) on public.public_chat_messages to anon,authenticated;
create policy read_visible_post_comments on public.post_comments for select to anon,authenticated using (((status = 'approved'::post_comment_status) AND (EXISTS ( SELECT 1
   FROM posts post
  WHERE ((post.id = post_comments.post_id) AND (post.published_at <= now()) AND (post.archived_at IS NULL))))));
create policy read_published_post_photos on public.post_photos for select to anon,authenticated using ((EXISTS ( SELECT 1
   FROM posts post
  WHERE ((post.id = post_photos.post_id) AND (post.published_at <= now()) AND (post.archived_at IS NULL)))));
create policy read_published_posts on public.posts for select to anon,authenticated using (((published_at <= now()) AND (archived_at IS NULL)));
create policy "visitors read public chat" on public.public_chat_messages for select to anon,authenticated using (true);
