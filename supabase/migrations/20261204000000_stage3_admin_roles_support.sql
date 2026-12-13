-- Stage 3: additive administrative roles, audit history and consent-based support.
-- Rollback: see supabase/ROLLBACK_STAGE3.md. Existing chat/application tables are retained.
begin;

create table if not exists private_community.community_roles (
  role_id text primary key check (role_id ~ '^[a-z][a-z0-9_.-]{1,63}$'),
  label text not null check (char_length(btrim(label)) between 1 and 48),
  color text not null default '#c9b8ff' check (color ~ '^#[0-9a-fA-F]{6}$'),
  description text not null default '' check (char_length(description) <= 240),
  position integer not null default 100,
  is_system boolean not null default false,
  assignable boolean not null default true,
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (role_id <> 'system.owner' or (is_system and not assignable))
);

create table if not exists private_community.community_permissions (
  permission_id text primary key check (permission_id ~ '^[a-z][a-z0-9_.-]{1,95}$'),
  label text not null,
  description text not null default '' check (char_length(description) <= 240),
  category text not null check (category in ('chat','games','moderation','community','filters','accounts')),
  available boolean not null default true,
  created_at timestamptz not null default now()
);

create table if not exists private_community.community_role_permissions (
  role_id text not null references private_community.community_roles(role_id) on delete cascade,
  permission_id text not null references private_community.community_permissions(permission_id) on delete restrict,
  primary key (role_id, permission_id)
);

create table if not exists private_community.community_user_roles (
  user_id uuid not null references auth.users(id) on delete cascade,
  role_id text not null references private_community.community_roles(role_id) on delete restrict,
  assigned_by text not null,
  assigned_at timestamptz not null default now(),
  primary key (user_id, role_id),
  constraint community_user_roles_not_owner check (role_id <> 'system.owner')
);
create index if not exists community_user_roles_role_user_idx
  on private_community.community_user_roles(role_id, user_id);

create table if not exists private_community.account_admin_state (
  user_id uuid primary key references auth.users(id) on delete cascade,
  blocked_at timestamptz,
  blocked_by text,
  block_reason text check (block_reason is null or char_length(block_reason) <= 500),
  updated_at timestamptz not null default now(),
  check ((blocked_at is null and blocked_by is null and block_reason is null)
      or (blocked_at is not null and blocked_by is not null and block_reason is not null))
);

create table if not exists private_community.admin_audit_log (
  id bigint generated always as identity primary key,
  actor_id text not null,
  actor_kind text not null check (actor_kind in ('firebase_owner','supabase_user')),
  action_key text not null check (action_key ~ '^[a-z][a-z0-9_.-]{1,95}$'),
  target_type text not null check (target_type in ('user','role','chat_application','comment','post','support_request','permission')),
  target_id text,
  reason text check (reason is null or char_length(reason) <= 500),
  details jsonb not null default '{}'::jsonb check (jsonb_typeof(details) = 'object'),
  created_at timestamptz not null default now()
);
create index if not exists admin_audit_log_created_idx on private_community.admin_audit_log(created_at desc, id desc);
create index if not exists admin_audit_log_actor_idx on private_community.admin_audit_log(actor_id, created_at desc);
create index if not exists admin_audit_log_target_idx on private_community.admin_audit_log(target_type, target_id, created_at desc);

create table if not exists private_community.account_support_requests (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  requested_by text not null,
  requested_scopes text[] not null check (cardinality(requested_scopes) between 1 and 2
    and requested_scopes <@ array['profile.read','profile.update']::text[]),
  status text not null default 'pending' check (status in ('pending','approved','denied','revoked','completed','expired')),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '24 hours'),
  responded_at timestamptz,
  active_until timestamptz,
  ended_at timestamptz,
  ended_by text,
  check ((status = 'approved' and active_until is not null and ended_at is null)
      or status <> 'approved')
);
create index if not exists account_support_requests_user_idx
  on private_community.account_support_requests(user_id, created_at desc);
create index if not exists account_support_requests_active_idx
  on private_community.account_support_requests(id, user_id, active_until)
  where status = 'approved';
create unique index if not exists account_support_one_open_request_idx
  on private_community.account_support_requests(user_id) where status in ('pending','approved');

create temporary table stage3_new_roles(role_id text primary key) on commit drop;
with seeded as (insert into private_community.community_roles(role_id,label,color,description,position,is_system,assignable)
values
 ('system.owner','Владелец','#f4b942','Отдельная защищённая Firebase-идентичность. Не назначается через роли.',0,true,false),
 ('system.user','Обычный пользователь','#c9b8ff','Базовый статус сообщества.',10,true,true),
 ('community.legend','Легенда','#8ecae6','Участник закрытого чата легенд.',20,true,true),
 ('community.moderator','Модератор','#90be6d','Ограниченная модерация комментариев.',30,true,true),
 ('game.mafia-player','Игрок мафии','#f28482','Метка будущих игровых функций; пока не открывает игру.',40,true,true)
on conflict (role_id) do nothing returning role_id) insert into stage3_new_roles select role_id from seeded;

insert into private_community.community_permissions(permission_id,label,description,category,available)
values
 ('chat.legend.read','Читать чат легенд','Доступ к сообщениям закрытого чата.','chat',true),
 ('chat.legend.write','Писать в чат легенд','Писать в закрытом чате при действующем допуске аккаунта.','chat',true),
 ('chat.public.write','Писать в публичном чате','Не отменяет отдельное одобрение заявки на публичный чат.','chat',false),
 ('game.mafia.access','Доступ к игре «Мафия»','Зарезервировано для будущего этапа; сейчас не применяется.','games',false),
 ('game.stats.read','Просмотр игровой статистики','Зарезервировано для будущего этапа; сейчас не применяется.','games',false),
 ('comments.moderate','Проверять комментарии','Одобрять или отклонять ожидающие комментарии.','moderation',true),
 ('comments.delete_any','Скрывать чужие комментарии','Убирать одобренные комментарии из обсуждения.','moderation',true),
 ('chat.moderate','Модерировать сообщения','Зарезервировано до реализации серверных операций модерации чата.','moderation',false),
 ('chat.delete_any','Удалять чужие сообщения','Зарезервировано до отдельного интерфейса удаления чата.','moderation',false),
 ('community.requests.manage','Обрабатывать заявки','Зарезервировано; заявки сейчас обрабатываются владельцем.','community',false),
 ('accounts.limited.manage','Ограниченное управление пользователями','Зарезервировано; права управления пользователями остаются у владельца.','accounts',false),
 ('filters.profanity.bypass','Исключение обычной автоцензуры','Не отменяет защиту от угроз, травли и запрещённого содержания.','filters',false)
on conflict (permission_id) do nothing;

insert into private_community.community_role_permissions(role_id,permission_id)
select defaults.* from (values
 ('community.legend','chat.legend.read'),('community.legend','chat.legend.write'),
 ('community.moderator','comments.moderate'),('community.moderator','comments.delete_any'),
 ('game.mafia-player','game.mafia.access')) defaults(role_id,permission_id) join stage3_new_roles using(role_id)
on conflict do nothing;

alter table private_community.community_roles enable row level security;
alter table private_community.community_permissions enable row level security;
alter table private_community.community_role_permissions enable row level security;
alter table private_community.community_user_roles enable row level security;
alter table private_community.account_admin_state enable row level security;
alter table private_community.admin_audit_log enable row level security;
alter table private_community.account_support_requests enable row level security;

alter table private_community.admin_audit_log drop constraint if exists admin_audit_log_actor_kind_check;
alter table private_community.admin_audit_log add constraint admin_audit_log_actor_kind_check
  check (actor_kind in ('firebase_owner','supabase_user','system'));

revoke all on private_community.community_roles, private_community.community_permissions,
  private_community.community_role_permissions, private_community.community_user_roles,
  private_community.account_admin_state, private_community.admin_audit_log,
  private_community.account_support_requests from public, anon, authenticated;
grant select, insert, update, delete on private_community.community_roles,
  private_community.community_permissions, private_community.community_role_permissions,
  private_community.community_user_roles, private_community.account_admin_state,
  private_community.account_support_requests to service_role;
grant select, insert on private_community.admin_audit_log to service_role;
grant usage, select on sequence private_community.admin_audit_log_id_seq to service_role;

create or replace function private_community.has_permission(target_user uuid, permission_key text)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1
    from private_community.community_user_roles ur
    join private_community.community_role_permissions rp using (role_id)
    join private_community.community_permissions p using (permission_id)
    join private_community.community_roles r using (role_id)
    where ur.user_id = target_user and p.permission_id = permission_key
      and exists(select 1 from auth.users u where u.id=ur.user_id and (u.banned_until is null or u.banned_until<=now())) and p.available and r.archived_at is null
      and (permission_key not in ('chat.legend.read','chat.legend.write') or private_community.can_chat(target_user))
  ) and not exists (
    select 1 from private_community.account_admin_state s
    where s.user_id = target_user and s.blocked_at is not null
  );
$$;
revoke all on function private_community.has_permission(uuid,text) from public, anon, authenticated;
grant execute on function private_community.has_permission(uuid,text) to service_role;

create or replace function public.community_effective_permissions()
returns setof text language sql stable security definer set search_path = '' as $$
  select p.permission_id from private_community.community_user_roles ur
  join private_community.community_role_permissions rp using (role_id)
  join private_community.community_permissions p using (permission_id)
  join private_community.community_roles r using (role_id)
  where ur.user_id = (select auth.uid()) and exists(select 1 from auth.users u where u.id=ur.user_id and (u.banned_until is null or u.banned_until<=now())) and p.available and r.archived_at is null
    and not exists(select 1 from private_community.account_admin_state s
      where s.user_id = (select auth.uid()) and s.blocked_at is not null)
    and (p.permission_id not in ('chat.legend.read','chat.legend.write') or private_community.can_chat((select auth.uid())))
  group by p.permission_id;
$$;
revoke all on function public.community_effective_permissions() from public, anon;
grant execute on function public.community_effective_permissions() to authenticated;

create or replace function private_community.can_chat(account_id uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists(select 1 from auth.users u where u.id=account_id
    and u.email_confirmed_at is not null and (u.banned_until is null or u.banned_until<=now())
    and not exists(select 1 from private_community.account_admin_state s
      where s.user_id=account_id and s.blocked_at is not null)
    and (exists(select 1 from private_community.account_phone_verifications v where v.user_id=account_id)
      or exists(select 1 from private_community.account_manual_approvals a where a.user_id=account_id)));
$$;

create or replace function public.community_account_can_participate()
returns boolean language sql stable security definer set search_path = '' as $$
  select exists(select 1 from auth.users u where u.id=(select auth.uid())
    and u.email_confirmed_at is not null and (u.banned_until is null or u.banned_until<=now())
    and not exists(select 1 from private_community.account_admin_state s
      where s.user_id=u.id and s.blocked_at is not null)
    and (exists(select 1 from private_community.account_phone_verifications v where v.user_id=u.id)
      or exists(select 1 from private_community.account_manual_approvals a where a.user_id=u.id)));
$$;

create or replace function public.community_profile_active()
returns boolean language sql stable security definer set search_path = '' as $$
  select exists(select 1 from auth.users u where u.id=(select auth.uid())
    and u.email_confirmed_at is not null and (u.banned_until is null or u.banned_until<=now())
    and not exists(select 1 from private_community.account_admin_state s
      where s.user_id=u.id and s.blocked_at is not null));
$$;

create or replace function public.community_chat_permissions(account_id uuid)
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'verified', private_community.can_chat(account_id),
    'application', (select status from public.chat_applications where user_id=account_id),
    'legend', private_community.can_chat(account_id) and (
      exists(select 1 from private_community.legend_members where user_id=account_id)
      or private_community.has_permission(account_id,'chat.legend.read'))
  ) where account_id=(select auth.uid()) or current_user='service_role';
$$;
revoke all on function public.community_chat_permissions(uuid) from public, anon, authenticated;
grant execute on function public.community_chat_permissions(uuid) to service_role;
revoke all on function public.read_community_owner_profile(uuid) from public, anon, authenticated;
grant execute on function public.read_community_owner_profile(uuid) to service_role;

create or replace function public.admin_list_community_users(
  p_query text, p_role text, p_status text, p_sort text, p_page integer
) returns jsonb language sql stable security definer set search_path = '' as $$
  with candidate as (
    select u.id, u.email, u.created_at, u.last_sign_in_at,
      u.email_confirmed_at is not null as email_confirmed,
      exists(select 1 from private_community.account_phone_verifications v where v.user_id=u.id) as phone_verified,
      u.banned_until is not null and u.banned_until > now() as auth_blocked,
      coalesce(p.display_name, left(coalesce(u.raw_user_meta_data->>'display_name',''),80)) as display_name,
      p.username, p.avatar,
      exists(select 1 from private_community.account_manual_approvals a where a.user_id=u.id) as manual_approved,
      coalesce(app.status::text,'') as application,
      private_community.can_chat(u.id) as can_chat,
      exists(select 1 from private_community.legend_members lm where lm.user_id=u.id)
        or private_community.has_permission(u.id,'chat.legend.read') as legacy_legend,
      (select regexp_replace(v.phone_e164, '^(.{0,3}).*(.{2})$', '\1••••\2')
       from private_community.account_phone_verifications v where v.user_id=u.id) as masked_phone,
      exists(select 1 from private_community.community_user_roles ur
        where ur.user_id=u.id and ur.role_id=p_role and p_role is not null) as role_match,
      exists(select 1 from private_community.account_admin_state s
        where s.user_id=u.id and s.blocked_at is not null) as manual_blocked,
      (select jsonb_agg(jsonb_build_object('id',r.role_id,'label',r.label,'color',r.color,'position',r.position)
         order by r.position,r.label)
       from private_community.community_user_roles ur join private_community.community_roles r using(role_id)
       where ur.user_id=u.id and r.archived_at is null) as roles,
      (select jsonb_agg(distinct rp.permission_id order by rp.permission_id)
       from private_community.community_user_roles ur
       join private_community.community_role_permissions rp using(role_id)
       join private_community.community_permissions pm using(permission_id)
       join private_community.community_roles rr using(role_id)
       where ur.user_id=u.id and (u.banned_until is null or u.banned_until<=now()) and pm.available and rr.archived_at is null
        and not exists(select 1 from private_community.account_admin_state s where s.user_id=u.id and s.blocked_at is not null)
        and (rp.permission_id not in ('chat.legend.read','chat.legend.write') or private_community.can_chat(u.id))) as permissions
    from auth.users u
    left join public.community_profiles p on p.user_id=u.id
    left join public.chat_applications app on app.user_id=u.id
    where p_query is null or btrim(p_query)='' or u.email ilike '%'||regexp_replace(btrim(p_query),'[%_]','','g')||'%'
      or coalesce(p.display_name,u.raw_user_meta_data->>'display_name','') ilike '%'||regexp_replace(btrim(p_query),'[%_]','','g')||'%'
      or coalesce(p.username,'') ilike '%'||regexp_replace(btrim(p_query),'[%_]','','g')||'%'
  ), filtered as (
    select * from candidate c where (p_role is null or p_role='' or c.role_match)
      and case coalesce(p_status,'all')
        when 'blocked' then c.auth_blocked or c.manual_blocked
        when 'confirmed' then c.email_confirmed
        when 'unconfirmed' then not c.email_confirmed
        when 'approved' then c.manual_approved
        when 'awaiting-approval' then not c.manual_approved
        when 'chat-approved' then c.application='approved'
        when 'chat-pending' then c.application='pending'
        else true end
  )
  select coalesce(jsonb_agg(to_jsonb(f) order by
    case when p_sort='name_asc' then lower(f.display_name) end asc,
    case when p_sort='name_desc' then lower(f.display_name) end desc,
    case when p_sort='created_asc' then f.created_at end asc,
    case when p_sort<>'created_asc' and p_sort not in ('name_asc','name_desc') then f.created_at end desc,
    f.id
  ), '[]'::jsonb)
  from (select * from filtered f order by
    case when p_sort='name_asc' then lower(f.display_name) end asc,
    case when p_sort='name_desc' then lower(f.display_name) end desc,
    case when p_sort='created_asc' then f.created_at end asc,
    case when p_sort<>'created_asc' and p_sort not in ('name_asc','name_desc') then f.created_at end desc,
    f.id offset (greatest(1,coalesce(p_page,1))-1)*30 limit 31) f;
$$;
revoke all on function public.admin_list_community_users(text,text,text,text,integer) from public, anon, authenticated;
grant execute on function public.admin_list_community_users(text,text,text,text,integer) to service_role;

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
        +(select count(*) from private_community.legend_messages m where m.author_id=u.id) as message_count
    from auth.users u left join public.community_profiles p on p.user_id=u.id
      left join public.chat_applications app on app.user_id=u.id where u.id=p_user_id
  ) x;
$$;
revoke all on function public.admin_community_user_detail(uuid) from public, anon, authenticated;
grant execute on function public.admin_community_user_detail(uuid) to service_role;

create or replace function public.admin_roles_catalog()
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'roles', coalesce((select jsonb_agg(jsonb_build_object(
      'id',r.role_id,'label',r.label,'color',r.color,'description',r.description,
      'position',r.position,'system',r.is_system,'assignable',r.assignable,'archived',r.archived_at is not null,
      'permissions',coalesce((select jsonb_agg(rp.permission_id order by rp.permission_id)
        from private_community.community_role_permissions rp where rp.role_id=r.role_id),'[]'::jsonb))
      order by r.position,r.label) from private_community.community_roles r), '[]'::jsonb),
    'permissions', coalesce((select jsonb_agg(jsonb_build_object(
      'id',p.permission_id,'label',p.label,'description',p.description,'category',p.category,'available',p.available)
      order by p.category,p.permission_id) from private_community.community_permissions p), '[]'::jsonb)
  );
$$;
revoke all on function public.admin_roles_catalog() from public, anon, authenticated;
grant execute on function public.admin_roles_catalog() to service_role;

create or replace function public.admin_save_role(
  p_role_id text, p_label text, p_color text, p_description text, p_position integer, p_archived boolean
) returns boolean language plpgsql set search_path = '' as $$
declare existing_system boolean;
begin
  select is_system into existing_system from private_community.community_roles where role_id=p_role_id;
  if p_role_id is null or p_role_id !~ '^[a-z][a-z0-9_.-]{1,63}$' or p_role_id='system.owner' then return false; end if;
  if p_label is null or char_length(btrim(p_label)) not between 1 and 48
    or p_color is null or p_color !~ '^#[0-9a-fA-F]{6}$' or char_length(coalesce(p_description,''))>240
    or p_position is null or p_position < 0 or p_position > 10000 then return false; end if;
  if existing_system is null then
    if p_role_id not like 'custom.%' or p_archived is true then return false; end if;
    insert into private_community.community_roles(role_id,label,color,description,position,is_system,assignable)
      values(p_role_id,btrim(p_label),p_color,btrim(coalesce(p_description,'')),p_position,false,true);
  else
    update private_community.community_roles set label=btrim(p_label),color=p_color,
      description=btrim(coalesce(p_description,'')),position=p_position,
      archived_at=case when p_archived then coalesce(archived_at,now()) else null end,updated_at=now()
      where role_id=p_role_id and p_role_id<>'system.owner';
  end if;
  return true;
end;
$$;
revoke all on function public.admin_save_role(text,text,text,text,integer,boolean) from public, anon, authenticated;
grant execute on function public.admin_save_role(text,text,text,text,integer,boolean) to service_role;

create or replace function public.admin_set_role_permissions(p_role_id text,p_permissions text[])
returns boolean language plpgsql set search_path = '' as $$
begin
  if p_role_id='system.owner' or not exists(select 1 from private_community.community_roles
      where role_id=p_role_id and archived_at is null) then return false; end if;
  if exists(select 1 from unnest(coalesce(p_permissions,'{}'::text[])) as entries(permission_id)
      left join private_community.community_permissions p on p.permission_id=entries.permission_id
      where p.permission_id is null) then return false; end if;
  delete from private_community.community_role_permissions where role_id=p_role_id;
  insert into private_community.community_role_permissions(role_id,permission_id)
    select p_role_id,entries.permission_id from unnest(coalesce(p_permissions,'{}'::text[])) as entries(permission_id)
    on conflict do nothing;
  return true;
end;
$$;
revoke all on function public.admin_set_role_permissions(text,text[]) from public, anon, authenticated;
grant execute on function public.admin_set_role_permissions(text,text[]) to service_role;

create or replace function public.admin_assign_role(p_user_id uuid,p_role_id text,p_actor text)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  if p_role_id='system.owner' or p_actor is null or char_length(p_actor)>128
    or not exists(select 1 from auth.users where id=p_user_id)
    or not exists(select 1 from private_community.community_roles where role_id=p_role_id and assignable and archived_at is null)
    then return false; end if;
  insert into private_community.community_user_roles(user_id,role_id,assigned_by)
    values(p_user_id,p_role_id,p_actor) on conflict (user_id,role_id) do nothing;
  return true;
end;
$$;
revoke all on function public.admin_assign_role(uuid,text,text) from public, anon, authenticated;
grant execute on function public.admin_assign_role(uuid,text,text) to service_role;

create or replace function public.admin_revoke_role(p_user_id uuid,p_role_id text)
returns boolean language plpgsql set search_path = '' as $$
declare removed boolean;
begin
  if p_role_id='system.owner' then return false; end if;
  delete from private_community.community_user_roles where user_id=p_user_id and role_id=p_role_id;
  removed := found;
  -- Legacy legend_members can predate this role assignment. Keep that independent
  -- grant intact; the owner can revoke legacy chat access through its own action.
  return removed;
end;
$$;
revoke all on function public.admin_revoke_role(uuid,text) from public, anon, authenticated;
grant execute on function public.admin_revoke_role(uuid,text) to service_role;

create or replace function public.admin_block_community_user(p_user_id uuid,p_actor text,p_reason text,p_blocked boolean)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  if p_actor is null or char_length(p_actor)>128 or not exists(select 1 from auth.users where id=p_user_id) then return false; end if;
  if p_blocked then
    if p_reason is null or char_length(btrim(p_reason)) not between 1 and 500 then return false; end if;
    insert into private_community.account_admin_state(user_id,blocked_at,blocked_by,block_reason,updated_at)
      values(p_user_id,now(),p_actor,btrim(p_reason),now())
      on conflict(user_id) do update set blocked_at=excluded.blocked_at,blocked_by=excluded.blocked_by,
        block_reason=excluded.block_reason,updated_at=now();
  else
    update private_community.account_admin_state set blocked_at=null,blocked_by=null,block_reason=null,updated_at=now()
      where user_id=p_user_id and blocked_at is not null;
  end if;
  return true;
end;
$$;
revoke all on function public.admin_block_community_user(uuid,text,text,boolean) from public, anon, authenticated;
grant execute on function public.admin_block_community_user(uuid,text,text,boolean) to service_role;

create or replace function public.admin_read_audit(p_user_id text,p_action text,p_page integer)
returns jsonb language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(to_jsonb(x) order by x.created_at desc,x.id desc),'[]'::jsonb)
  from (select id,actor_id,actor_kind,action_key,target_type,target_id,reason,details,created_at
    from private_community.admin_audit_log
    where (p_user_id is null or p_user_id='' or target_id=p_user_id or actor_id=p_user_id)
      and (p_action is null or p_action='' or action_key like p_action||'%')
    order by created_at desc,id desc offset (greatest(1,coalesce(p_page,1))-1)*30 limit 31) x;
$$;
revoke all on function public.admin_read_audit(text,text,integer) from public, anon, authenticated;
grant execute on function public.admin_read_audit(text,text,integer) to service_role;

create or replace function public.admin_append_audit(
  p_actor_id text,p_actor_kind text,p_action text,p_target_type text,p_target_id text,
  p_reason text,p_details jsonb
) returns boolean language plpgsql set search_path = '' as $$
begin
  if p_actor_id is null or char_length(p_actor_id)>128
    or p_actor_kind not in ('firebase_owner','supabase_user','system')
    or p_action is null or p_action !~ '^[a-z][a-z0-9_.-]{1,95}$'
    or p_target_type not in ('user','role','chat_application','comment','post','support_request','permission')
    or (p_target_id is not null and char_length(p_target_id)>128)
    or (p_reason is not null and (char_length(p_reason)>500 or p_reason ~* '(\+?[0-9][0-9 ()-]{5,}[0-9]|password|token|sms.?code|secret)'))
    or jsonb_typeof(coalesce(p_details,'{}'::jsonb))<>'object'
    or coalesce(p_details,'{}'::jsonb) ?| array['phone','full_phone','password','token','sms_code','secret','email']
    then return false; end if;
  insert into private_community.admin_audit_log(actor_id,actor_kind,action_key,target_type,target_id,reason,details)
    values(p_actor_id,p_actor_kind,p_action,p_target_type,p_target_id,nullif(btrim(p_reason),''),coalesce(p_details,'{}'::jsonb));
  return true;
end;
$$;
revoke all on function public.admin_append_audit(text,text,text,text,text,text,jsonb) from public, anon, authenticated;
grant execute on function public.admin_append_audit(text,text,text,text,text,text,jsonb) to service_role;

create or replace function public.community_my_support_requests()
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('id',r.id,'scopes',r.requested_scopes,'status',
    case when (r.status='pending' and r.expires_at<=now()) or (r.status='approved' and r.active_until<=now()) then 'expired' else r.status end,
    'created_at',r.created_at,'expires_at',r.expires_at,'active_until',r.active_until)
    order by r.created_at desc),'[]'::jsonb)
  from private_community.account_support_requests r where r.user_id=(select auth.uid())
    and r.status in ('pending','approved');
$$;
revoke all on function public.community_my_support_requests() from public, anon;
grant execute on function public.community_my_support_requests() to authenticated;

create or replace function public.community_respond_support_request(p_request_id uuid,p_decision text)
returns boolean language plpgsql security definer set search_path = '' as $$
declare changed integer;
begin
  if (select auth.uid()) is null or p_decision not in ('approve','deny') then return false; end if;
  update private_community.account_support_requests set
    status=case when p_decision='approve' then 'approved' else 'denied' end,
    responded_at=now(),active_until=case when p_decision='approve' then now()+interval '30 minutes' else null end
  where id=p_request_id and user_id=(select auth.uid()) and status='pending' and expires_at>now();
  get diagnostics changed = row_count;
  if changed=1 then
    insert into private_community.admin_audit_log(actor_id,actor_kind,action_key,target_type,target_id,details)
      values((select auth.uid())::text,'supabase_user','support.'||p_decision,'support_request',p_request_id::text,'{}'::jsonb);
  end if;
  return changed=1;
end;
$$;
revoke all on function public.community_respond_support_request(uuid,text) from public, anon;
grant execute on function public.community_respond_support_request(uuid,text) to authenticated;

create or replace function public.community_revoke_support_request(p_request_id uuid)
returns boolean language plpgsql security definer set search_path = '' as $$
declare changed integer;
begin
  if (select auth.uid()) is null then return false; end if;
  update private_community.account_support_requests set status='revoked',ended_at=now(),ended_by=(select auth.uid())::text
    where id=p_request_id and user_id=(select auth.uid()) and status='approved' and active_until>now();
  get diagnostics changed = row_count;
  if changed=1 then
    insert into private_community.admin_audit_log(actor_id,actor_kind,action_key,target_type,target_id,details)
      values((select auth.uid())::text,'supabase_user','support.revoked','support_request',p_request_id::text,'{}'::jsonb);
  end if;
  return changed=1;
end;
$$;
revoke all on function public.community_revoke_support_request(uuid) from public, anon;
grant execute on function public.community_revoke_support_request(uuid) to authenticated;

create or replace function public.admin_create_support_request(p_user_id uuid,p_actor text,p_scopes text[])
returns uuid language plpgsql security definer set search_path = '' as $$
declare created uuid;
begin
  if p_actor is null or not exists(select 1 from auth.users where id=p_user_id)
    or cardinality(p_scopes) not between 1 and 2 or not (p_scopes <@ array['profile.read','profile.update']::text[])
    then return null; end if;
  insert into private_community.account_support_requests(user_id,requested_by,requested_scopes)
    values(p_user_id,p_actor,p_scopes) returning id into created;
  return created;
end;
$$;
revoke all on function public.admin_create_support_request(uuid,text,text[]) from public, anon, authenticated;
grant execute on function public.admin_create_support_request(uuid,text,text[]) to service_role;

create or replace function public.admin_support_requests(p_page integer)
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(to_jsonb(x) order by x.created_at desc,x.id desc),'[]'::jsonb)
  from (select r.id,r.user_id,r.requested_by,r.requested_scopes,r.status,r.created_at,r.expires_at,r.active_until,r.ended_at,r.ended_by,
      u.email,coalesce(p.display_name,left(coalesce(u.raw_user_meta_data->>'display_name',''),80)) as display_name,p.username
    from private_community.account_support_requests r join auth.users u on u.id=r.user_id
    left join public.community_profiles p on p.user_id=u.id
    order by r.created_at desc,r.id desc offset (greatest(1,coalesce(p_page,1))-1)*30 limit 31) x;
$$;
revoke all on function public.admin_support_requests(integer) from public, anon, authenticated;
grant execute on function public.admin_support_requests(integer) to service_role;

create or replace function public.admin_end_support_request(p_request_id uuid,p_actor text,p_status text)
returns boolean language plpgsql set search_path = '' as $$
declare changed integer;
begin
  if p_actor is null or p_status not in ('completed','expired') then return false; end if;
  update private_community.account_support_requests set status=p_status,ended_at=now(),ended_by=p_actor
    where id=p_request_id and status='approved';
  get diagnostics changed=row_count;
  return changed=1;
end;
$$;
revoke all on function public.admin_end_support_request(uuid,text,text) from public, anon, authenticated;
grant execute on function public.admin_end_support_request(uuid,text,text) to service_role;

create or replace function public.admin_get_support_request(p_request_id uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select to_jsonb(x) from (
    select r.id,r.user_id,r.requested_by,r.requested_scopes,r.status,r.created_at,r.expires_at,r.active_until,
      u.email,coalesce(p.display_name,left(coalesce(u.raw_user_meta_data->>'display_name',''),80)) as display_name,p.username
    from private_community.account_support_requests r join auth.users u on u.id=r.user_id
    left join public.community_profiles p on p.user_id=u.id where r.id=p_request_id
  ) x;
$$;
revoke all on function public.admin_get_support_request(uuid) from public, anon, authenticated;
grant execute on function public.admin_get_support_request(uuid) to service_role;

create or replace function public.admin_expire_support_requests()
returns integer language plpgsql set search_path = '' as $$
declare changed integer;
begin
  update private_community.account_support_requests set status='expired',ended_at=now(),ended_by='system'
    where (status='pending' and expires_at<=now()) or (status='approved' and active_until<=now());
  get diagnostics changed=row_count;
  if changed>0 then
    insert into private_community.admin_audit_log(actor_id,actor_kind,action_key,target_type,details)
      values('system','system','support.expired','support_request',jsonb_build_object('count',changed));
  end if;
  return changed;
end;
$$;
revoke all on function public.admin_expire_support_requests() from public, anon, authenticated;
grant execute on function public.admin_expire_support_requests() to service_role;

create or replace function public.admin_has_permission(p_user_id uuid,p_permission text)
returns boolean language sql stable set search_path = '' as $$
  select private_community.has_permission(p_user_id,p_permission);
$$;
revoke all on function public.admin_has_permission(uuid,text) from public, anon, authenticated;
grant execute on function public.admin_has_permission(uuid,text) to service_role;

create or replace function public.admin_read_supported_profile(p_request_id uuid,p_actor text)
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object('display_name',p.display_name,'username',p.username,'avatar',p.avatar)
  from private_community.account_support_requests r join public.community_profiles p using(user_id)
  where r.id=p_request_id and r.requested_by=p_actor and r.status='approved'
    and r.active_until>statement_timestamp() and 'profile.read'=any(r.requested_scopes);
$$;
revoke all on function public.admin_read_supported_profile(uuid,text) from public,anon,authenticated;
grant execute on function public.admin_read_supported_profile(uuid,text) to service_role;

create or replace function public.admin_update_supported_profile(p_request_id uuid,p_actor text,p_values jsonb)
returns jsonb language plpgsql set search_path = '' as $$
declare result jsonb; target_user uuid;
begin
  select user_id into target_user from private_community.account_support_requests
    where id=p_request_id and requested_by=p_actor and status='approved' and active_until>clock_timestamp()
      and 'profile.update'=any(requested_scopes) for update;
  if not found then return null; end if;
  if p_values is null or jsonb_typeof(p_values)<>'object' or exists(
    select 1 from jsonb_object_keys(p_values) as fields(key) where fields.key not in ('display_name','avatar')
  ) then return null; end if;
  update public.community_profiles set
    display_name=case when p_values ? 'display_name' then btrim(p_values->>'display_name') else display_name end,
    avatar=case when p_values ? 'avatar' then p_values->>'avatar' else avatar end
  where user_id=target_user returning jsonb_build_object('updated',true) into result;
  if result is not null then
    insert into private_community.admin_audit_log(actor_id,actor_kind,action_key,target_type,target_id,details)
    values(p_actor,'firebase_owner','support.profile.updated','user',target_user::text,jsonb_build_object('support_request_id',p_request_id,'changed_fields',(select jsonb_agg(key) from jsonb_object_keys(p_values) key)));
  end if;
  return result;
end;
$$;
revoke all on function public.admin_update_supported_profile(uuid,text,jsonb) from public, anon, authenticated;
grant execute on function public.admin_update_supported_profile(uuid,text,jsonb) to service_role;

create or replace function public.read_community_legend_chat(account_id uuid, as_owner boolean)
returns table(id uuid,body text,created_at timestamptz,author_name text,author_username text,author_avatar text,owner_message boolean)
language sql stable set search_path = '' as $$
  select m.id,m.body,m.created_at,m.author_name,m.author_username,m.author_avatar,m.owner_message
  from private_community.legend_messages m
  where as_owner is true or (private_community.can_chat(account_id) and (
    exists(select 1 from private_community.legend_members where user_id=account_id)
    or private_community.has_permission(account_id,'chat.legend.read')))
  order by m.created_at desc,m.id desc limit 50;
$$;
revoke all on function public.read_community_legend_chat(uuid,boolean) from public, anon, authenticated;
grant execute on function public.read_community_legend_chat(uuid,boolean) to service_role;

create or replace function public.send_community_chat(account_id uuid,as_owner boolean,room text,message text)
returns boolean language plpgsql set search_path = '' as $$
declare profile public.community_profiles%rowtype;
begin
  if room not in ('public','legend') or char_length(btrim(message)) not between 1 and 2000 then return false; end if;
  if as_owner is true then
    profile.display_name:='Драгош'; profile.username:='dragos'; profile.avatar:='👑'; account_id:=null;
  else
    if not private_community.can_chat(account_id) then return false; end if;
    if room='legend' and not (
      exists(select 1 from private_community.legend_members where user_id=account_id)
      or private_community.has_permission(account_id,'chat.legend.write')) then return false; end if;
    if room='public' and not exists(select 1 from public.chat_applications where user_id=account_id and status='approved') then return false; end if;
    select * into profile from public.community_profiles where user_id=account_id;
    if not found then return false; end if;
  end if;
  if room='public' then
    insert into public.public_chat_messages(author_id,body,author_name,author_username,author_avatar,owner_message)
      values(account_id,btrim(message),profile.display_name,profile.username,profile.avatar,as_owner is true);
  else
    insert into private_community.legend_messages(author_id,body,author_name,author_username,author_avatar,owner_message)
      values(account_id,btrim(message),profile.display_name,profile.username,profile.avatar,as_owner is true);
  end if;
  return true;
end;
$$;
revoke all on function public.send_community_chat(uuid,boolean,text,text) from public, anon, authenticated;
grant execute on function public.send_community_chat(uuid,boolean,text,text) to service_role;

commit;
