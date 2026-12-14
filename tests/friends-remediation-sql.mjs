// node tests/friends-remediation-sql.mjs /absolute/path/to/pglite/dist/index.js
// Verifies D-04 (decline cooldown, 20-pending cap, LIMIT 200) and D-06 (room expiry status)
// on top of the complete 4.1 + 4.2 migration chain in in-memory PGlite.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const { PGlite } = await import(pathToFileURL(process.argv[2]));
const db = new PGlite();
const sql = async file => db.exec(await readFile(new URL(file, import.meta.url), 'utf8'));
const rows = async (query, args = []) => (await db.query(query, args)).rows;
const value = async (query, args = []) => (await rows('select ' + query + ' as result', args))[0].result;

const migrations = [
  '20261204000000_stage3_admin_roles_support.sql',
  '20261204010000_atomic_admin.sql',
  '20261206000000_expand_profile_avatars.sql',
  '20261206010000_owner_profile_comments.sql',
  '20261207000000_game_statistics.sql',
  '20261207010000_username_availability.sql',
  '20261213000000_friends_mvp.sql',
  '20261214000000_friend_rooms.sql',
  '20261214010000_friend_notifications.sql',
  '20261214020000_friends_abuse_and_room_lifecycle.sql',
];

const uuid = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const [a, b, c] = [1, 2, 3].map(uuid);
const game_id = 'games/tic-tac-toe-online.js';

const login = async id => {
  await db.exec('reset role');
  await value("set_config('test.uid',$1,false)", [id]);
  await db.exec('set role authenticated');
};

const rpc = (operation, params = {}) => {
  const keys = Object.keys(params);
  const args = ['operation => $1', ...keys.map((key, i) => key + ' => $' + (i + 2))];
  return value('public.friends_mvp(' + args.join(',') + ')', [operation, ...Object.values(params)]);
};

const inbox = () => value("public.friend_notifications(p_action=>'list')");

try {
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth;
    create table auth.users(id uuid primary key, email text, created_at timestamptz,
      last_sign_in_at timestamptz, email_confirmed_at timestamptz, banned_until timestamptz,
      invited_at timestamptz, raw_user_meta_data jsonb);
    create function auth.uid() returns uuid language sql stable as $$
      select current_setting('test.uid',true)::uuid
    $$;
    grant usage on schema auth to anon,authenticated,service_role;
  `);
  await sql('../preview/schema.sql');
  await sql('fixtures/friends-schema.sql');
  for (const [id, name] of [[a, 'alice'], [b, 'bobby'], [c, 'carol']]) {
    await db.query('insert into auth.users(id,email_confirmed_at) values($1,now())', [id]);
    await db.query(
      "insert into public.community_profiles(user_id,username,display_name,avatar) values($1,$2,$2,'🐾')",
      [id, name]
    );
  }
  const initialProfiles = await rows('select user_id, username from public.community_profiles order by username');
  for (const file of migrations) await sql('../supabase/migrations/' + file);
  assert.deepEqual(
    await rows('select user_id, username from public.community_profiles order by username'),
    initialProfiles
  );

  // Verify RPC signature, SECURITY DEFINER, search_path="", and cooldown table RLS/grants
  const [sig] = await rows(`
    select pronargs, pronargdefaults, proargnames, prosecdef, proconfig,
      has_function_privilege('anon', oid, 'execute') as guest,
      has_function_privilege('authenticated', oid, 'execute') as member
    from pg_proc where pronamespace='public'::regnamespace and proname='friends_mvp'
  `);
  assert.deepEqual(sig.proargnames, ['operation', 'handle', 'target', 'decision', 'game_id']);
  assert.equal(sig.pronargdefaults, 4);
  assert.equal(sig.prosecdef, true);
  assert.deepEqual(sig.proconfig, ['search_path=""']);
  assert.equal(sig.guest, false);
  assert.equal(sig.member, true);

  const [cooldownMeta] = await rows(`
    select relrowsecurity from pg_class
    where relnamespace='private_community'::regnamespace and relname='friend_request_cooldowns'
  `);
  assert.equal(cooldownMeta.relrowsecurity, true);

  await login(a);
  await assert.rejects(rows('select * from private_community.friend_request_cooldowns'), /permission denied/);

  // D-04(a): Immediate re-send after decline is RATE_LIMITED and does not flood notifications; backoff escalates
  const req1 = await rpc('send', { handle: 'bobby' });
  await login(b);
  assert.equal((await inbox()).unread, 1);
  await rpc('respond', { target: req1.id, decision: 'decline' });

  await login(a);
  await assert.rejects(rpc('send', { handle: 'bobby' }), /RATE_LIMITED/);
  await login(b);
  assert.equal((await inbox()).unread, 1, 'Blocked re-send must not create extra notifications');

  // Escalate to 2nd decline (1h) and 3rd decline (24h)
  await db.exec("reset role; update private_community.friend_request_cooldowns set cooldown_until = clock_timestamp() - interval '1 second'");
  await login(a);
  const req2 = await rpc('send', { handle: 'bobby' });
  await login(b);
  await rpc('respond', { target: req2.id, decision: 'decline' });
  await db.exec('reset role');
  const [after2] = await rows('select declined_count, cooldown_until > clock_timestamp() + interval \'50 minutes\' as over_50m from private_community.friend_request_cooldowns');
  assert.equal(after2.declined_count, 2);
  assert.equal(after2.over_50m, true);

  await db.exec("update private_community.friend_request_cooldowns set cooldown_until = clock_timestamp() - interval '1 second'");
  await login(a);
  const req3 = await rpc('send', { handle: 'bobby' });
  await login(b);
  await rpc('respond', { target: req3.id, decision: 'decline' });
  await db.exec('reset role');
  const [after3] = await rows('select declined_count, cooldown_until > clock_timestamp() + interval \'23 hours\' as over_23h from private_community.friend_request_cooldowns');
  assert.equal(after3.declined_count, 3);
  assert.equal(after3.over_23h, true);

  // Reverse direction (decliner bobby -> alice) remains allowed and acceptance clears cooldown state
  await login(b);
  const reverseReq = await rpc('send', { handle: 'alice' });
  await login(a);
  await rpc('respond', { target: reverseReq.id, decision: 'accept' });
  await db.exec('reset role');
  assert.equal(await value('(select count(*)::int from private_community.friend_request_cooldowns)'), 0);

  // D-06: Accepted game invite reflects 30-minute room expiry in friends_mvp('invites')
  await login(a);
  const inv = await rpc('invite', { target: b, game_id });
  await login(b);
  await rpc('answer', { target: inv.id, decision: 'accept' });
  const liveInvites = await rpc('invites');
  assert.equal(liveInvites[0].status, 'accepted');
  assert.ok(Date.parse(liveInvites[0].expiresAt) > Date.now() + 20 * 60 * 1000, 'Accepted invite exposes 30m room expiry');

  await db.exec("reset role; update private_community.friend_rooms set expires_at = clock_timestamp() - interval '1 minute'");
  await login(b);
  assert.equal((await rpc('invites'))[0].status, 'expired');
  await assert.rejects(value('public.friend_room(p_invite_id=>$1)', [inv.id]), /EXPIRED/);

  // Legacy/unbacked accepted invite without room row also reports expired
  const inv2 = await rpc('invite', { target: a, game_id });
  await login(a);
  await rpc('answer', { target: inv2.id, decision: 'accept' });
  await db.exec('reset role; delete from private_community.friend_rooms');
  await login(a);
  assert.equal((await rpc('invites'))[0].status, 'expired');

  // D-04(b): Outgoing pending request cap (20) & D-04(c): list LIMIT 200
  await db.exec('reset role');
  for (let i = 10; i < 220; i++) {
    const id = uuid(i);
    const uname = 'peer_' + String(i).padStart(3, '0');
    await db.query('insert into auth.users(id,email_confirmed_at) values($1,now())', [id]);
    await db.query(
      "insert into public.community_profiles(user_id,username,display_name,avatar) values($1,$2,$2,'🐾')",
      [id, uname]
    );
  }

  await login(c);
  for (let i = 10; i < 30; i++) {
    const uname = 'peer_' + String(i).padStart(3, '0');
    await rpc('send', { handle: uname });
  }
  await assert.rejects(rpc('send', { handle: 'peer_030' }), /RATE_LIMITED/);

  // Seed 205 accepted friendships for carol -> friends_mvp('friends') enforces LIMIT 200
  await db.exec("reset role; delete from private_community.friend_links where sender = '" + c + "'");
  for (let i = 10; i < 215; i++) {
    await db.query(
      'insert into private_community.friend_links(sender,recipient,accepted_at) values($1,$2,now())',
      [c, uuid(i)]
    );
  }
  await login(c);
  const friendsList = await rpc('friends');
  assert.equal(friendsList.length, 200);

  console.log('PASS 4.1 + 4.2 remediation SQL: decline cooldown/escalation, 20-pending cap, LIMIT 200, and room expiry status');
} catch (error) {
  console.error(error.code, error.message?.slice(0, 260), error.stack?.match(/friends-remediation-sql\.mjs:\d+/)?.[0]);
  process.exitCode = 1;
} finally {
  await db.close();
}
