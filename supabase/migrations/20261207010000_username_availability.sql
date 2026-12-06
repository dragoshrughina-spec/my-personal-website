-- Return availability without granting access to other users' profiles.
create function public.available_community_username(candidate text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    auth.uid() is not null
    and lower(btrim(candidate)) ~ '^[a-z0-9_]{3,24}$'
    and lower(btrim(candidate)) <> 'dragos'
    and not exists (
      select from public.community_profiles p
      where p.username = lower(btrim(candidate))
        and p.user_id <> auth.uid()
    ), false);
$$;
revoke all on function public.available_community_username(text) from public, anon, authenticated;
grant execute on function public.available_community_username(text) to authenticated;
