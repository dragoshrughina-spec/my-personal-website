// node tests/friend-rooms.mjs /absolute/path/to/pglite/dist/index.js
// In-memory PostgreSQL only. Synthetic auth and pre-v4.1 schema, no hosted connection.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
const { PGlite } = await import(pathToFileURL(process.argv[2]));
const db = new PGlite();
const sql = async (file) => db.exec(await readFile(new URL(file, import.meta.url), 'utf8'));
const rows = async (query, args=[]) => (await db.query(query,args)).rows;
const value = async (query,args=[]) => (await rows('select '+query+' as result',args))[0].result;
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
  await sql('../supabase/migrations/20261215010000_friend_match_records.sql');
  await sql('../supabase/migrations/20261215020000_admin_match_summaries.sql');
  const record = peer => peer ? value('public.friend_match_record(p_peer=>$1)',[peer]) : value('public.friend_match_record()');
  const read = id => value('public.friend_room(p_invite_id=>$1)',[id]);
  const move = (id,cell,revision) => value(
    'public.play_friend_move(p_invite_id=>$1,p_cell=>$2,p_revision=>$3)', [id,cell,revision]);
  const game_id = 'games/tic-tac-toe-online.js';
  const invite = async()=> (await rpc('invite',{target:b,game_id})).id;
  const accept = target => rpc('answer',{decision:'accept',target});

  await db.exec('set role anon');
  await assert.rejects(record(),/permission denied/);
  await assert.rejects(read(a),/permission denied/);
  await assert.rejects(move(a,1,0),/permission denied/);
  await login(a);
  const request=await rpc('send',{handle:'bobby'});
  await login(b);
  await rpc('respond',{decision:'accept',target:request.id});
  await login(a);
  const refused = await invite();
  await assert.rejects(read(refused),/NOT_FOUND/);
  await login(b);
  await rpc('answer',{decision:'decline',target:refused});
  await assert.rejects(read(refused),/NOT_FOUND/);
  await login(a);
  const stale=await invite();
  await db.exec("reset role; update private_community.friend_games set created_at=now()-interval '1 hour',expires_at=now()-interval '1 minute'");
  await login(b);
  await assert.rejects(accept(stale),/EXPIRED/);
  await assert.rejects(read(stale),/NOT_FOUND/);

  async function start() {
    await login(a);
    const id = await invite();
    await login(b);
    await accept(id);
    await assert.rejects(accept(id),/NOT_FOUND/);
    return id;
  }
  const id=await start();
  const room=await read(id);
  assert.deepEqual(await record(a),{wins:0,losses:0,draws:0});
  await assert.rejects(rows('select * from private_community.friend_match_records'),/permission denied/);
  await assert.rejects(rows('update private_community.friend_match_records set wins_a=1'),/permission denied/);
  assert.equal(room.mark,'O');
  assert.equal(room.turn,'X');
  assert.notEqual(room.roomId,id);
  assert.equal(room.revision,0);
  assert.equal(room.result,null);
  assert.deepEqual(room.board,Array(9).fill(''));
  assert.ok(Number.isFinite(Date.parse(room.expiresAt)));
  await assert.rejects(move(id,1,0),/WRONG_TURN/);
  await login(c);
  await assert.rejects(read(id),/NOT_FOUND/);
  await assert.rejects(move(id,0,0),/NOT_FOUND/);
  await assert.rejects(read(room.roomId),/NOT_FOUND/);
  await login(a);
  await assert.rejects(value('count(*) from private_community.friend_rooms'),/permission denied/);
  assert.equal((await read(id)).roomId,room.roomId);
  assert.equal((await read(id)).mark,'X');
  await assert.rejects(invite(),/INVITE_PENDING/);
  await assert.rejects(move(id,9,0),/INVALID_CELL/);
  await assert.rejects(move(id,null,0),/INVALID_CELL/);
  await assert.rejects(move(id,0,null),/STALE_REVISION/);
  assert.equal((await move(id,0,0)).board[0],'X');
  await assert.rejects(move(id,1,0),/STALE_REVISION/);
  await login(b);
  await assert.rejects(move(id,0,1),/OCCUPIED/);
  await move(id,3,1);
  await login(a);
  await move(id,1,2);
  await login(b);
  await move(id,4,3);
  await login(a);
  assert.equal((await move(id,2,4)).result,'X');
  await assert.rejects(move(id,5,5),/GAME_OVER/);

  assert.deepEqual(await record(b),{wins:1,losses:0,draws:0});
  await login(b);
  assert.deepEqual(await record(a),{wins:0,losses:1,draws:0});
  await login(c);
  await assert.rejects(record(a),/NOT_FOUND/);
  assert.deepEqual(await record(),{wins:0,losses:0,draws:0});
  const rematch=await start();
  await assert.rejects(read(id),/NOT_FOUND/);
  assert.notEqual((await read(rematch)).roomId,room.roomId);
  let last;
  for(const [i,cell] of [0,1,2,4,3,5,7,6,8].entries()){
    await login(i%2===0?a:b);
    last = await move(rematch,cell,i);
  }
  assert.equal(last.result,'draw');
  assert.deepEqual(await record(),{wins:1,losses:0,draws:1});
  // Swap marks, O wins this time. The link direction and winner differ from X.
  await login(b);
  const reverse=(await rpc('invite',{target:a,game_id})).id;
  await login(a);
  await accept(reverse);
  for(const [i,cell] of [0,3,1,4,8,5].entries()){
    await login(i%2===0?b:a);
    last=await move(reverse,cell,i);
  }
  assert.equal(last.result,'O');
  assert.deepEqual(await record(b),{wins:2,losses:0,draws:1});
  await assert.rejects(move(reverse,6,6),/GAME_OVER/);
  const report = () => value('public.admin_game_stats(0)');
  const detail = () => value('public.admin_community_user_detail($1)',[a]);
  await assert.rejects(report(),/permission denied/);
  await assert.rejects(detail(),/permission denied/);
  await db.exec('reset role; set role anon');
  await assert.rejects(report(),/permission denied/);
  await assert.rejects(detail(),/permission denied/);
  await db.exec('reset role');
  await db.query("insert into private_community.game_totals(player,game,metric,score) values ($1,'button','clicks',11)",[a]);
  await db.exec('set role service_role');
  const summary = await report();
  assert.deepEqual([summary.players,summary.matches,summary.clicks,summary.hasMore],[2,3,11,false]);
  assert.deepEqual(summary.rows.map(r=>r.played),[3,3]);
  assert.equal(JSON.stringify(summary).includes(b),false);
  assert.deepEqual((await detail()).game_stats,{wins:2,losses:0,draws:1,clicks:11});
  assert.deepEqual((await value('public.admin_game_stats(1)')).rows,[]);
  console.log('PASS owner stats: ACL, 3 matches counted once, 2 unique players, totals, page boundary');
  const final=await start();
  await db.exec('reset role');
  await db.query("update auth.users set banned_until=now()+interval '1 minute' where id=$1",[a]);
  await login(b);
  await assert.rejects(read(final),/NOT_FOUND/);
  await assert.rejects(record(a),/NOT_FOUND/);
  await login(a);
  await assert.rejects(record(),/PROFILE_REQUIRED/);
  await assert.rejects(move(final,0,0),/NOT_FOUND/);
  await db.exec("reset role; update auth.users set banned_until=null; update private_community.friend_rooms set expires_at=now()-interval '1 minute'");
  await login(a);
  await assert.rejects(read(final),/EXPIRED/);
  await assert.rejects(move(final,0,0),/EXPIRED/);
  await rpc('remove',{target:b});
  await login(b);
  await assert.rejects(read(final),/NOT_FOUND/);
  await assert.rejects(record(a),/NOT_FOUND/);
  assert.deepEqual(await record(),{wins:0,losses:2,draws:1});
  console.log('PASS match records: X/O, draw, no duplicates, guest, third party, ban, removal');
  await db.exec('reset role');
  assert.equal(await value('(select count(*)::integer from private_community.friend_rooms)'),0);
  console.log('PASS private friend rooms, access, turn order, replay, win, draw, expiry, removal');
} catch (error) {
  console.error(error.code, error.message.slice(0,260), error.stack?.match(/friend-rooms.mjs:\d+/)?.[0]);
  process.exitCode=1;
} finally {
  await db.close();
}
