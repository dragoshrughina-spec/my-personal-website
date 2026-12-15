-- Synthetic roles and session identity, isolated tests only.
create role anon; create role authenticated; create role service_role bypassrls;
create schema auth;
create table auth.users(id uuid primary key, email text, created_at timestamptz,
  last_sign_in_at timestamptz, email_confirmed_at timestamptz, banned_until timestamptz,
  invited_at timestamptz, raw_user_meta_data jsonb);
create function auth.uid() returns uuid language sql stable as $$
  select current_setting('test.uid',true)::uuid
$$;
grant usage on schema auth to anon,authenticated,service_role;
