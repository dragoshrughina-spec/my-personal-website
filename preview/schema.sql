-- Выполнить только в новом пустом проекте Supabase для предпросмотра.
begin;
create table public.community_profiles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  display_name text not null check (char_length(display_name) between 1 and 40),
  username text not null unique check (username ~ '^[a-z0-9_]{3,24}$' and username <> 'dragos'),
  avatar text not null check (avatar in ('🐾','😺','🦊','🐸','🐻','🦉','🌙','⭐','🎮','🎵','👻','🚀'))
);
alter table public.community_profiles enable row level security;
revoke all on public.community_profiles from public, anon, authenticated;
grant select, insert, update on public.community_profiles to authenticated;
create policy preview_read_own on public.community_profiles for select to authenticated
  using (user_id = (select auth.uid()));
create policy preview_insert_own on public.community_profiles for insert to authenticated
  with check (user_id = (select auth.uid()));
create policy preview_update_own on public.community_profiles for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

-- No chat or moderation backend in the account preview.
create function public.community_account_can_participate()
returns boolean language sql stable set search_path = '' as $$ select false $$;
revoke all on function public.community_account_can_participate() from public, anon;
grant execute on function public.community_account_can_participate() to authenticated;
commit;
