# Откат миграции этапа 3

Миграция `migrations/20261204000000_stage3_admin_roles_support.sql` не должна автоматически запускаться в рабочей базе. До запуска в изолированной staging-среде сохраните резервную копию схемы и подтвердите, что новая версия Edge Function совместима с фактическими grants и типами установленной базы.

## Порядок отката

После миграции `20261204010000_atomic_admin.sql` остановить приём команд, завершить обработку очереди и проверить отсутствие строк со статусом pending/sending в private_community.admin_outbox. Для спорной доставки письма требуется сверка с Auth. Перед откатом сохранить журнал, квитанции и историю выполненных доставок в закрытой резервной копии. Откат сохраняет последние значения banned_until в Auth.

1. Остановить новые запросы к режимам `roles`, `admin-audit`, `support` и `support-account`; вернуть `site-posts` к исходнику ветки до этапа 3 (commit `293809b4261e27f89e762bb3a692326299df9e35`).
2. Экспортировать журнал, решения по запросам поддержки и назначения статусов, созданные после миграции. Не копировать секреты и полные телефонные номера.
3. Выполнить SQL ниже транзакцией в той же staging-базе. Он удаляет только новые данные этапа 3, восстанавливает старые проверки чатов и участия, но сохраняет ужесточённые grants для сервисных RPC с чувствительной информацией.
4. Проверить старые заявки, членство легенд, ручное одобрение, публичный чат и комментарии. Откат схемы не запускает удаление пользователей.

```sql
begin;

do $$
begin
  if to_regclass('private_community.admin_outbox') is not null then
    if exists(select from private_community.admin_outbox where status<>'done') then
      raise exception 'Resolve pending deliveries before rollback';
    end if;
  end if;
end;
$$;

drop function if exists public.admin_pending_delivery();
drop function if exists public.admin_finish_delivery(uuid,uuid);
drop function if exists public.admin_claim_delivery(uuid);
drop function if exists public.admin_command(uuid,text,text,text,jsonb);
drop table if exists private_community.admin_outbox restrict;
drop table if exists private_community.admin_commands restrict;

drop function if exists public.admin_list_community_users(text,text,text,text,integer);
drop function if exists public.admin_community_user_detail(uuid);
drop function if exists public.admin_roles_catalog();
drop function if exists public.admin_save_role(text,text,text,text,integer,boolean);
drop function if exists public.admin_set_role_permissions(text,text[]);
drop function if exists public.admin_assign_role(uuid,text,text);
drop function if exists public.admin_revoke_role(uuid,text);
drop function if exists public.admin_block_community_user(uuid,text,text,boolean);
drop function if exists public.admin_read_audit(text,text,integer);
drop function if exists public.admin_append_audit(text,text,text,text,text,text,jsonb);
drop function if exists public.community_my_support_requests();
drop function if exists public.community_respond_support_request(uuid,text);
drop function if exists public.community_revoke_support_request(uuid);
drop function if exists public.admin_create_support_request(uuid,text,text[]);
drop function if exists public.admin_support_requests(integer);
drop function if exists public.admin_end_support_request(uuid,text,text);
drop function if exists public.admin_get_support_request(uuid);
drop function if exists public.admin_expire_support_requests();
drop function if exists public.admin_has_permission(uuid,text);
drop function if exists public.admin_read_supported_profile(uuid,text);
drop function if exists public.admin_update_supported_profile(uuid,text,jsonb);
drop function if exists public.community_effective_permissions();

create or replace function public.community_account_can_participate()
returns boolean language sql stable security definer set search_path = '' as $$
  select exists(select 1 from auth.users u where u.id=(select auth.uid())
    and u.email_confirmed_at is not null and (u.banned_until is null or u.banned_until<=now())
    and (exists(select 1 from private_community.account_phone_verifications v where v.user_id=u.id)
      or exists(select 1 from private_community.account_manual_approvals a where a.user_id=u.id)));
$$;

create or replace function public.community_profile_active()
returns boolean language sql stable security definer set search_path = '' as $$
  select exists(select 1 from auth.users u where u.id=(select auth.uid())
    and u.email_confirmed_at is not null and (u.banned_until is null or u.banned_until<=now()));
$$;

create or replace function private_community.can_chat(account_id uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists(select 1 from auth.users u where u.id=account_id
    and u.email_confirmed_at is not null and (u.banned_until is null or u.banned_until<=now())
    and (exists(select 1 from private_community.account_phone_verifications v where v.user_id=account_id)
      or exists(select 1 from private_community.account_manual_approvals a where a.user_id=account_id)));
$$;

create or replace function public.community_chat_permissions(account_id uuid)
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'verified', private_community.can_chat(account_id),
    'application', (select status from public.chat_applications where user_id=account_id),
    'legend', private_community.can_chat(account_id)
      and exists(select 1 from private_community.legend_members where user_id=account_id)
  );
$$;

create or replace function public.read_community_legend_chat(account_id uuid,as_owner boolean)
returns table(id uuid,body text,created_at timestamptz,author_name text,author_username text,author_avatar text,owner_message boolean)
language sql stable set search_path = '' as $$
  select m.id,m.body,m.created_at,m.author_name,m.author_username,m.author_avatar,m.owner_message
  from private_community.legend_messages m
  where as_owner is true or (private_community.can_chat(account_id)
    and exists(select 1 from private_community.legend_members where user_id=account_id))
  order by m.created_at desc,m.id desc limit 50;
$$;

create or replace function public.send_community_chat(account_id uuid,as_owner boolean,room text,message text)
returns boolean language plpgsql set search_path = '' as $$
declare profile public.community_profiles%rowtype;
begin
  if room not in ('public','legend') or char_length(btrim(message)) not between 1 and 2000 then return false; end if;
  if as_owner is true then
    profile.display_name:='Драгош'; profile.username:='dragos'; profile.avatar:='👑'; account_id:=null;
  else
    if not private_community.can_chat(account_id) then return false; end if;
    if room='legend' and not exists(select 1 from private_community.legend_members where user_id=account_id) then return false; end if;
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

drop function if exists private_community.has_permission(uuid,text);
drop table if exists private_community.account_support_requests restrict;
drop table if exists private_community.account_admin_state restrict;
drop table if exists private_community.community_user_roles restrict;
drop table if exists private_community.community_role_permissions restrict;
drop table if exists private_community.community_permissions restrict;
drop table if exists private_community.community_roles restrict;
drop table if exists private_community.admin_audit_log restrict;

commit;
```

`read_community_owner_profile(uuid)` остаётся доступной только `service_role`; её прежняя широкая возможность чтения телефонного номера не восстанавливается.
