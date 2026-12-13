import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const migration = await readFile(new URL('../supabase/migrations/20261204000000_stage3_admin_roles_support.sql', import.meta.url), 'utf8');
const edge = await readFile(new URL('../supabase/functions/site-posts/index.ts', import.meta.url), 'utf8');
const adminUi = await readFile(new URL('../js/community-admin.js', import.meta.url), 'utf8');
const accountUi = await readFile(new URL('../js/account.js', import.meta.url), 'utf8');
const html = await readFile(new URL('../admin.html', import.meta.url), 'utf8');

test('owner status is immutable and never assignable', () => {
  assert.match(migration, /role_id <> 'system\.owner'/);
  assert.match(migration, /if p_role_id='system\.owner' then return false/);
  assert.match(edge, /action\.role_id === "system\.owner"/);
  assert.match(edge, /payload\.sub === owner/);
});

test('role assignment supports multiple stable role ids and is server gated', () => {
  assert.match(migration, /primary key \(user_id, role_id\)/);
  assert.match(migration, /community_user_roles_not_owner/);
  assert.match(migration, /grant execute on function public\.admin_assign_role\(uuid,text,text\) to service_role/);
  assert.match(migration, /from public, anon, authenticated/);
  assert.match(edge, /role\.assigned/);
  assert.match(edge, /role\.revoked/);
});

test('revoking a new role preserves independent legacy legend membership', () => {
  const start = migration.indexOf('create or replace function public.admin_revoke_role');
  const end = migration.indexOf('create or replace function public.admin_block_community_user');
  const revoke = migration.slice(start, end);
  assert.match(revoke, /Keep that independent/);
  assert.doesNotMatch(revoke, /delete from private_community\.legend_members/);
});

test('effective permissions are live database joins and blocked users lose them', () => {
  assert.match(migration, /private_community\.has_permission/);
  assert.match(migration, /not exists \(\s*select 1 from private_community\.account_admin_state/);
  assert.match(migration, /create or replace function private_community\.can_chat/);
  assert.match(migration, /community_role_permissions/);
  assert.match(migration, /grant execute on function public\.community_effective_permissions\(\) to authenticated/);
});

test('email, manual approval, SMS, and per-chat access remain separate', () => {
  assert.match(migration, /email_confirmed_at is not null/);
  assert.match(migration, /account_phone_verifications/);
  assert.match(migration, /account_manual_approvals/);
  assert.match(migration, /chat_applications where user_id=account_id and status='approved'/);
  assert.match(migration, /private_community\.legend_members/);
  assert.doesNotMatch(migration, /set_community_manual_approval[^;]*phone_confirmed_at/s);
});

test('user list is searched and paged on the server with masked phone fields', () => {
  assert.match(edge, /admin_list_community_users/);
  assert.match(edge, /p_query: query, p_role: role, p_status: status, p_sort: sort, p_page: page/);
  assert.match(migration, /offset \(greatest\(1,coalesce\(p_page,1\)\)-1\)\*30 limit 31/);
  assert.match(migration, /as masked_phone/);
  assert.doesNotMatch(edge, /read_community_owner_profile/);
  assert.match(adminUi, /account\.masked_phone/);
});

test('moderation needs a server-checked privilege and logs the real actor', () => {
  assert.match(edge, /moderationActor\(request, mode === "published-comments" \? "comments\.delete_any" : "comments\.moderate"\)/);
  assert.match(edge, /ownerDb\.auth\.getUser\(token\)/);
  assert.match(edge, /admin_has_permission/);
  assert.match(edge, /comment\.approved/);
  assert.match(edge, /comment\.hidden/);
});

test('support consent is scoped, revocable, short lived, and profile only', () => {
  assert.match(migration, /active_until=case when p_decision='approve' then now\(\)\+interval '30 minutes'/);
  assert.match(migration, /community_revoke_support_request/);
  assert.match(migration, /requested_scopes <@ array\['profile\.read','profile\.update'\]/);
  assert.match(edge, /grant\.requested_by !== actor\.id/);
  assert.match(edge, /requested_scopes\.includes\("profile\.update"\)/);
  assert.match(edge, /Only the approved nickname and avatar fields can be changed/);
  assert.match(accountUi, /community_respond_support_request/);
  assert.match(accountUi, /community_revoke_support_request/);
});

test('administrative audit is append-only for clients and includes moderation changes', () => {
  assert.match(migration, /alter table private_community\.admin_audit_log enable row level security/);
  assert.match(migration, /grant select, insert on private_community\.admin_audit_log to service_role/);
  assert.match(migration, /admin_append_audit/);
  assert.match(migration, /admin_read_audit/);
  assert.match(edge, /account\.blocked/);
  assert.match(edge, /role\.assigned/);
  assert.match(edge, /chat\.access\.changed/);
  assert.match(adminUi, /auditRow\(entry\)/);
});

test('untrusted profile and comment text is rendered as text and destructive deletion is disabled', () => {
  assert.match(adminUi, /node\.textContent = String\(text\)/);
  assert.doesNotMatch(adminUi, /\.innerHTML\s*=/);
  assert.match(edge, /Account deletion is disabled until the separate data-retention flow is implemented/);
  assert.match(html, /data-view-panel="comments"/);
});
