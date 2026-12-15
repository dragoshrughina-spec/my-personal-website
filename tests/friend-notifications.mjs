// node tests/friend-notifications.mjs /absolute/path/to/pglite/dist/index.js
// In-memory PostgreSQL only. Synthetic auth and pre-v4.1 schema, no hosted connection.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
const { PGlite } = await import(pathToFileURL(process.argv[2]));
const db = new PGlite();
const sql = async (file) => db.exec(await readFile(new URL(file, import.meta.url), 'utf8'));
const rows = async (query, args=[]) => (await db.query(query,args)).rows;
const value = async (query,args=[]) => (await rows('select '+query+' as result',args))[0].result;
import { migrations as chain } from './fixtures/friends-migrations.mjs';
const migrations = [
  '20261204000000_stage3_admin_roles_support.sql',
  '20261204010000_atomic_admin.sql',
  '20261206000000_expand_profile_avatars.sql',
  '20261206010000_owner_profile_comments.sql',
  '20261207000000_game_statistics.sql',
  '20261207010000_username_availability.sql',
];
const [a,b,c] = [1,2,3].map(i=>'00000000-0000-4000-8000-00000000000'+i);
const login = async id => {
  await db.exec('reset role');
  await value("set_config('test.uid',$1,false)",[id]);
  await db.exec('set role authenticated');
};
const rpc = (operation, params={}) => {
  const keys = Object.keys(params);
  assert.ok(keys.every(k=>['target','handle','decision','game_id'].includes(k)));
  const args = ['operation => $1',...keys.map((key,i)=>key+' => $'+(i+2))];
  return value('public.friends_mvp('+args.join(',')+')',[operation,...Object.values(params)]);
};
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
  for (const [id, name] of [[a,'alice'],[b,'bobby'],[c,'carol']]) {
    await db.query('insert into auth.users(id,email_confirmed_at) values($1,now())',[id]);
    await db.query("insert into public.community_profiles(user_id,username,display_name,avatar) values($1,$2,$2,'🐾')",[id,name]);
  }
  const profiles = () => rows('select * from public.community_profiles order by username');
  const initial = await profiles();
  for (const file of migrations) await sql('../supabase/migrations/'+file);
  await sql('../supabase/migrations/20261213000000_friends_mvp.sql');
  assert.deepEqual(await profiles(),initial);
  await sql('../supabase/migrations/20261214000000_friend_rooms.sql');
  await sql('../supabase/migrations/20261214010000_friend_notifications.sql');
  const inbox = (action='list',id=undefined) => id === undefined
    ? value('public.friend_notifications(p_action=>$1)',[action])
    : value('public.friend_notifications(p_id=>$1,p_action=>$2)',[id,action]);
  const game_id='games/tic-tac-toe-online.js';
  const invite=async target=>(await rpc('invite',{target,game_id})).id;
  const respond=(target,decision)=>rpc('answer',{target,decision});
  const empty={unread:0,items:[]};
  await db.exec('set role anon');
  await assert.rejects(inbox(),/permission denied/);
  await login(a);
  await assert.rejects(rows('select * from private_community.friend_notifications'),/permission denied/);
  await assert.rejects(rows('insert into private_community.friend_notifications default values'),/permission denied/);
  await assert.rejects(inbox('send'),/INVALID_OPERATION/);
  await assert.rejects(inbox(null),/INVALID_OPERATION/);
  await assert.rejects(inbox('read'),/INVALID_OPERATION/);
  await assert.rejects(inbox('read_all',b),/INVALID_OPERATION/);
  const request=await rpc('send',{handle:'bobby'});
  await assert.rejects(rpc('send',{handle:'bobby'}),/PAIR_EXISTS/);
  assert.deepEqual(await inbox(),empty);
  await login(b);
  const first=await inbox();
  assert.equal(first.unread,1);
  assert.equal(first.items.length,1);
  const item=first.items[0];
  assert.deepEqual(Object.keys(item).sort(),['createdAt','id','kind','read','username']);
  assert.equal(item.kind,'friend_request');
  assert.equal(item.username,'alice');
  assert.equal(item.read,false);
  assert.ok(Number.isFinite(Date.parse(item.createdAt)));
  await login(c);
  await assert.rejects(inbox('read',item.id),/NOT_FOUND/);
  assert.deepEqual(await inbox('read_all'),empty);
  await login(b);
  assert.deepEqual(await inbox(),first);
  assert.equal((await inbox('read',item.id)).unread,0);
  assert.equal((await inbox('read',item.id)).items[0].read,true);
  await rpc('respond',{target:request.id,decision:'accept'});
  // Invite in reverse order of the original friend request.
  const game=await invite(a);
  await assert.rejects(invite(a),/INVITE_PENDING/);
  await login(a);
  const list=await inbox();
  assert.equal(list.unread,2);
  assert.deepEqual(list.items.map(i=>[i.kind,i.username]),
    [['game_invite','bobby'],['friend_accepted','bobby']]);
  await respond(game,'decline');
  await assert.rejects(respond(game,'decline'),/NOT_FOUND/);
  const again=await invite(b);
  await login(b);
  assert.deepEqual((await inbox()).items.map(i=>i.kind),['game_invite','game_declined','friend_request']);
  await respond(again,'accept');
  await login(a);
  const accepted=await inbox();
  assert.equal(accepted.items[0].kind,'game_accepted');
  assert.equal(accepted.unread,3);
  const all=await inbox('read_all');
  assert.ok(all.items.every(i=>i.read));
  assert.equal(all.unread,0);
  await login(b);
  assert.equal((await inbox()).unread,2);
  await db.exec('reset role');
  await db.query("update auth.users set banned_until=now()+interval '1 hour' where id=$1",[a]);
  await login(a);
  await assert.rejects(inbox(),/PROFILE_REQUIRED/);
  await login(b);
  assert.ok((await inbox()).items.every(i=>i.username===null));
  await db.exec("reset role; update auth.users set banned_until=null; update private_community.friend_rooms set expires_at=now()-interval '1 minute'");
  // Successive rematches use the UPDATE path. Retention counts only the newest 50.
  for(let i=0;i<51;i++) {
    await login(a);
    const next=await invite(b);
    await login(b);
    await respond(next,'decline');
  }
  const latest=await inbox();
  assert.equal(latest.items.length,50);
  assert.equal(latest.unread,50);
  assert.equal(new Set(latest.items.map(i=>i.id)).size,50);
  assert.ok(latest.items.every(i=>i.kind==='game_invite'));
  await assert.rejects(inbox('read',item.id),/NOT_FOUND/);
  await login(a);
  assert.equal((await inbox()).unread,50);
  await login(c);
  assert.deepEqual(await inbox(),empty);
  assert.deepEqual(await profiles(),[initial[2]]);
  console.log('PASS five notification events, roles, projection, upsert, read isolation and retention');
  // Install on top of populated inboxes. Opting out cannot erase or mark past events.
  for(const file of chain.slice(chain.indexOf('20261214020000_friends_abuse_and_room_lifecycle.sql'),chain.indexOf('20261215030000_friend_notification_settings.sql')+1)) {
    await db.exec('reset role');
    await sql('../supabase/migrations/'+file);
  }
  const prefs=(...args)=>args.length
    ? value('public.friend_notification_settings(p_games=>$2,p_friends=>$1)',args)
    : value('public.friend_notification_settings()');
  const enabled={friends:true,games:true};
  await db.exec('set role anon');
  await assert.rejects(prefs(),/permission denied/);
  await login(b);
  await assert.rejects(rows('select * from private_community.friend_notification_preferences'),/permission denied/);
  await assert.rejects(value('public.friend_notification_settings(p_games=>true)'),/INVALID_OPERATION/);
  assert.deepEqual(await prefs(),enabled);
  assert.deepEqual(await prefs(false,true),{friends:false,games:true});
  assert.deepEqual(await inbox(),latest);
  await login(c);
  assert.deepEqual(await prefs(),enabled);
  await prefs(false,true);
  const muted=await rpc('send',{handle:'bobby'});
  await login(b);
  assert.deepEqual(await inbox(),latest);
  await rpc('respond',{target:muted.id,decision:'accept'});
  await login(c);
  assert.deepEqual(await inbox(),empty);
  const delivered=await invite(b);
  await login(b);
  assert.equal((await inbox()).items[0].username,'carol');
  await respond(delivered,'decline');
  const beforeMute=await inbox();
  await prefs(true,false);
  await login(c);
  assert.equal((await inbox()).items[0].kind,'game_declined');
  const silent=await invite(b);
  await login(b);
  assert.deepEqual(await inbox(),beforeMute);
  await respond(silent,'accept');
  await login(c);
  assert.equal((await inbox()).items[0].kind,'game_accepted');
  await login(b);
  assert.deepEqual(await prefs(true,true),enabled);
  await db.exec('reset role');
  await db.query("update auth.users set banned_until=now()+interval '1 hour' where id=$1",[b]);
  await login(b);
  await assert.rejects(prefs(),/PROFILE_REQUIRED/);
  await assert.rejects(prefs(false,false),/PROFILE_REQUIRED/);
  console.log('PASS notification preferences: opt-in, mute by category, retention, recipient isolation, restrictions');
} catch(error) {
  console.error(error.code, error.message.slice(0,260), error.stack?.match(/friend-notifications.mjs:\d+/)?.[0]);
  process.exitCode=1;
} finally {
  await db.close();
}
