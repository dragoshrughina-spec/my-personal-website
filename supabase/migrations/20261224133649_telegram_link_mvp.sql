-- Telegram is an optional, separate identity link. Never an authentication provider.
-- Full phone numbers and Telegram access/refresh/ID tokens are deliberately not persisted.
begin;

create table private_community.telegram_links (
  user_id uuid primary key references auth.users(id) on delete cascade,
  telegram_subject text not null unique check (telegram_subject ~ '^[A-Za-z0-9._~-]{1,255}$'),
  telegram_id text unique check (telegram_id ~ '^[1-9][0-9]{0,19}$'),
  username text check (username ~ '^[A-Za-z0-9_]{1,32}$'),
  phone_masked text check (phone_masked ~ '^••••[0-9]{4}$'),
  phone_consent_at timestamptz,
  phone_verified_at timestamptz,
  linked_at timestamptz not null default statement_timestamp(),
  check ((phone_masked is null and phone_verified_at is null) or
         (phone_masked is not null and phone_verified_at is not null and phone_consent_at is not null))
);

-- One pending attempt per account; choosing replace never modifies the old link
-- until successful verified commit. Nothing here is exposed through PostgREST.
create table private_community.telegram_link_attempts (
  user_id uuid primary key references auth.users(id) on delete cascade,
  attempt_id uuid not null unique,
  state_digest text not null unique check (state_digest ~ '^[0-9a-f]{64}$'),
  nonce text not null check (nonce ~ '^[A-Za-z0-9_-]{43}$'),
  code_verifier text not null check (code_verifier ~ '^[A-Za-z0-9_-]{43}$'),
  want_phone boolean not null,
  replace_existing boolean not null,
  claimed boolean not null default false,
  created_at timestamptz not null,
  expires_at timestamptz not null,
  check (expires_at = created_at + interval '5 minutes')
);
create index telegram_link_attempts_expires_idx on private_community.telegram_link_attempts(expires_at);
alter table private_community.telegram_links enable row level security;
alter table private_community.telegram_link_attempts enable row level security;
revoke all on private_community.telegram_links, private_community.telegram_link_attempts
  from public, anon, authenticated, service_role;

-- Explicitly assignable by the site's already protected role-management path.
-- It is intentionally NOT granted to any existing role.
insert into private_community.community_permissions(permission_id,label,description,category,available)
values ('accounts.telegram.read','Просмотр привязки Telegram',
  'Только подтверждённый статус привязки и маска номера. Полный номер не хранится.','accounts',true)
on conflict (permission_id) do nothing;

create function private_community.telegram_eligible(p_actor uuid) returns boolean
language sql stable security definer set search_path='' as $$
  select exists(select 1 from auth.users u
    where u.id=p_actor and u.email_confirmed_at is not null
      and (u.banned_until is null or u.banned_until <= statement_timestamp())
      and not exists(select 1 from private_community.account_admin_state s
        where s.user_id=u.id and s.blocked_at is not null));
$$;

-- Future full-participation gate predicate. Actor must be obtained by the
-- calling trusted RPC from auth.uid()/verified server identity, never UI data.
-- Deliberately independent of optional username, numeric profile ID and phone.
create function private_community.telegram_link_active(p_actor uuid) returns boolean
language sql stable security definer set search_path='' as $$
  select private_community.telegram_eligible(p_actor)
    and exists(select 1 from private_community.telegram_links where user_id=p_actor);
$$;

create function private_community.telegram_link_card(p_actor uuid) returns jsonb
language sql stable security definer set search_path='' as $$
  select jsonb_build_object('telegramId',telegram_id,'username',username,
    'phoneVerified',phone_verified_at is not null,'phoneMasked',phone_masked,'linkedAt',linked_at)
  from private_community.telegram_links where user_id=p_actor;
$$;

create function private_community.telegram_actor_lock(p_actor uuid) returns void
language sql volatile set search_path='' as $$
  select pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('telegram-link:'||p_actor::text,0));
$$;

revoke all on function private_community.telegram_eligible(uuid),
  private_community.telegram_link_active(uuid), private_community.telegram_link_card(uuid), private_community.telegram_actor_lock(uuid)
  from public, anon, authenticated, service_role;

-- All public RPC names below have EXECUTE for service_role ONLY. The independently
-- authenticated Edge adapter supplies p_actor from Supabase Auth, never request JSON.
create function public.telegram_link_status(p_actor uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
  if not exists(select 1 from auth.users where id=p_actor) then raise exception 'UNAUTHORIZED'; end if;
  return jsonb_build_object('link',private_community.telegram_link_card(p_actor));
end;
$$;

create function public.telegram_link_start(
  p_actor uuid, p_attempt uuid, p_state_digest text, p_nonce text, p_verifier text,
  p_phone boolean, p_replace boolean
) returns jsonb
language plpgsql security definer set search_path='' as $$
declare t timestamptz:=clock_timestamp();
begin
  if not private_community.telegram_eligible(p_actor) then raise exception 'NOT_ELIGIBLE'; end if;
  if p_attempt is null or p_phone is null or p_replace is null
    or coalesce(p_state_digest,'') !~ '^[0-9a-f]{64}$'
    or coalesce(p_nonce,'') !~ '^[A-Za-z0-9_-]{43}$'
    or coalesce(p_verifier,'') !~ '^[A-Za-z0-9_-]{43}$'
    then raise exception 'INVALID'; end if;
  perform private_community.telegram_actor_lock(p_actor);
  t:=clock_timestamp();
  if not private_community.telegram_eligible(p_actor) then raise exception 'NOT_ELIGIBLE'; end if;
  if not p_replace and exists(select 1 from private_community.telegram_links where user_id=p_actor)
    then raise exception 'ALREADY_LINKED'; end if;
  if exists(select 1 from private_community.telegram_link_attempts
    where user_id=p_actor and created_at>t-interval '3 seconds')
    then raise exception 'RATE_LIMITED'; end if;
  insert into private_community.telegram_link_attempts
    (user_id,attempt_id,state_digest,nonce,code_verifier,want_phone,replace_existing,created_at,expires_at)
  values (p_actor,p_attempt,p_state_digest,p_nonce,p_verifier,p_phone,p_replace,t,t+interval '5 minutes')
  on conflict (user_id) do update set attempt_id=excluded.attempt_id,
    state_digest=excluded.state_digest,nonce=excluded.nonce,code_verifier=excluded.code_verifier,
    want_phone=excluded.want_phone,replace_existing=excluded.replace_existing,claimed=false,
    created_at=excluded.created_at,expires_at=excluded.expires_at;
  return jsonb_build_object('expiresAt',t+interval '5 minutes');
end;
$$;

create function public.telegram_link_claim(p_actor uuid,p_state_digest text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare a private_community.telegram_link_attempts;
begin
  if not private_community.telegram_eligible(p_actor) then raise exception 'NOT_ELIGIBLE'; end if;
  perform private_community.telegram_actor_lock(p_actor);
  if not private_community.telegram_eligible(p_actor) then raise exception 'NOT_ELIGIBLE'; end if;
  update private_community.telegram_link_attempts set claimed=true
    where user_id=p_actor and state_digest=p_state_digest and not claimed and expires_at>clock_timestamp()
    returning * into a;
  if not found then raise exception 'STATE_EXPIRED'; end if;
  return jsonb_build_object('attemptId',a.attempt_id,'nonce',a.nonce,'verifier',a.code_verifier,
    'phoneConsent',a.want_phone);
end;
$$;

create function public.telegram_link_complete(
  p_actor uuid,p_attempt uuid,p_subject text,p_telegram_id text,p_username text,p_phone_masked text
) returns jsonb
language plpgsql security definer set search_path='' as $$
declare a private_community.telegram_link_attempts;
begin
  if not private_community.telegram_eligible(p_actor) then raise exception 'NOT_ELIGIBLE'; end if;
  perform private_community.telegram_actor_lock(p_actor);
  if not private_community.telegram_eligible(p_actor) then raise exception 'NOT_ELIGIBLE'; end if;
  select * into a from private_community.telegram_link_attempts where user_id=p_actor
    and attempt_id=p_attempt and claimed and expires_at>clock_timestamp() for update;
  if not found then raise exception 'STATE_EXPIRED'; end if;
  if coalesce(p_subject,'') !~ '^[A-Za-z0-9._~-]{1,255}$'
    or (p_telegram_id is not null and p_telegram_id !~ '^[1-9][0-9]{0,19}$')
    or (p_username is not null and p_username !~ '^[A-Za-z0-9_]{1,32}$')
    or (p_phone_masked is not null and (not a.want_phone or p_phone_masked !~ '^••••[0-9]{4}$'))
    then raise exception 'INVALID'; end if;
  if not a.replace_existing and exists(select 1 from private_community.telegram_links where user_id=p_actor)
    then raise exception 'ALREADY_LINKED'; end if;
  begin
    insert into private_community.telegram_links
      (user_id,telegram_subject,telegram_id,username,phone_masked,phone_consent_at,phone_verified_at)
    values (p_actor,p_subject,p_telegram_id,p_username,p_phone_masked,
      case when a.want_phone then a.created_at end,
      case when p_phone_masked is not null then clock_timestamp() end)
    on conflict (user_id) do update set telegram_subject=excluded.telegram_subject,
      telegram_id=excluded.telegram_id,username=excluded.username,phone_masked=excluded.phone_masked,
      phone_consent_at=excluded.phone_consent_at,phone_verified_at=excluded.phone_verified_at,
      linked_at=clock_timestamp();
  exception when unique_violation then
    -- No account ID or collision details leave this boundary; old link remains intact.
    raise exception 'TELEGRAM_UNAVAILABLE';
  end;
  delete from private_community.telegram_link_attempts where user_id=p_actor and attempt_id=p_attempt;
  return jsonb_build_object('link',private_community.telegram_link_card(p_actor));
end;
$$;

create function public.telegram_link_abort(p_actor uuid,p_attempt uuid) returns boolean
language plpgsql security definer set search_path='' as $$
begin
  perform private_community.telegram_actor_lock(p_actor);
  delete from private_community.telegram_link_attempts
    where user_id=p_actor and attempt_id=p_attempt and claimed;
  return true;
end;
$$;

create function public.telegram_link_unlink(p_actor uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
begin
  if not exists(select 1 from auth.users where id=p_actor) then raise exception 'UNAUTHORIZED'; end if;
  perform private_community.telegram_actor_lock(p_actor);
  delete from private_community.telegram_link_attempts where user_id=p_actor;
  delete from private_community.telegram_links where user_id=p_actor;
  return jsonb_build_object('link',null);
end;
$$;

create function public.telegram_link_admin_status(p_actor text,p_kind text,p_target uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor_uuid uuid;
begin
  if p_target is null or p_actor is null then raise exception 'UNAUTHORIZED'; end if;
  if p_kind='supabase_user' then
    if p_actor !~ '^[a-fA-F0-9]{8}(-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12}$'
      then raise exception 'UNAUTHORIZED'; end if;
    actor_uuid:=p_actor::uuid;
    if not private_community.telegram_eligible(actor_uuid)
      or not coalesce(private_community.has_permission(actor_uuid,'accounts.telegram.read'),false)
      then raise exception 'UNAUTHORIZED'; end if;
  elsif p_kind='firebase_owner' then
    -- Service-role trust boundary: Edge passes this kind only after strict
    -- verification against an explicitly configured Firebase project + owner UID.
    if char_length(p_actor) not between 1 and 128 then raise exception 'UNAUTHORIZED'; end if;
  else raise exception 'UNAUTHORIZED';
  end if;
  insert into private_community.admin_audit_log(actor_id,actor_kind,action_key,target_type,target_id)
    values (p_actor,p_kind,'accounts.telegram.read','user',p_target::text);
  return jsonb_build_object('link',private_community.telegram_link_card(p_target));
end;
$$;

-- Optional bounded maintenance RPC; configure scheduling separately before launch.
create function public.telegram_link_purge_expired(p_limit integer default 1000) returns integer
language plpgsql security definer set search_path='' as $$
declare n integer;
begin
  if p_limit is null or p_limit not between 1 and 1000 then raise exception 'INVALID'; end if;
  with expired as (
    select user_id from private_community.telegram_link_attempts
      where expires_at<=clock_timestamp() order by expires_at limit p_limit for update skip locked
  )
  delete from private_community.telegram_link_attempts a using expired e where a.user_id=e.user_id;
  get diagnostics n=row_count; return n;
end;
$$;

revoke all on function
  public.telegram_link_status(uuid),
  public.telegram_link_start(uuid,uuid,text,text,text,boolean,boolean),
  public.telegram_link_claim(uuid,text),
  public.telegram_link_complete(uuid,uuid,text,text,text,text),
  public.telegram_link_abort(uuid,uuid),
  public.telegram_link_unlink(uuid),
  public.telegram_link_admin_status(text,text,uuid),
  public.telegram_link_purge_expired(integer)
  from public,anon,authenticated,service_role;
grant execute on function
  public.telegram_link_status(uuid),
  public.telegram_link_start(uuid,uuid,text,text,text,boolean,boolean),
  public.telegram_link_claim(uuid,text),
  public.telegram_link_complete(uuid,uuid,text,text,text,text),
  public.telegram_link_abort(uuid,uuid),
  public.telegram_link_unlink(uuid),
  public.telegram_link_admin_status(text,text,uuid),
  public.telegram_link_purge_expired(integer)
  to service_role;

commit;
