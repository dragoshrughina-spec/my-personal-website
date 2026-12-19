// node tests/pixel-staging-chain.mjs <absolute-pglite-dist/index.js>
// Disposable local DB only. The fixture emulates auth.uid(); it does not verify JWTs.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {board, id, place, scalar, stats} from './fixtures/pixel.mjs';
import {migrations} from './fixtures/friends-migrations.mjs';

const staging = [
  '20261213000000_friends_mvp.sql',
  '20261214000000_friend_rooms.sql',
  '20261214010000_friend_notifications.sql',
  '20261214020000_friends_abuse_and_room_lifecycle.sql',
  '20261215000000_friends_sender_quota.sql',
  '20261215050000_friend_blocks.sql',
  '20261216010000_pixel_battle.sql',
  '20261217010000_pixel_realtime.sql',
  '20261219200000_pixel_delivery_recovery.sql'
];
const {PGlite} = await import(pathToFileURL(process.argv[2]).href);
const db = new PGlite();
const one = (sql,args) => scalar(db,sql,args);
const denied = {code:'42501'};
const refused = message => ({code:'P0001',message});
const friend = (op,handle=null,target=null,decision=null,game=null) =>
  one('select public.friends_mvp($1,$2,$3,$4,$5)',[op,handle,target,decision,game]);
const block = (action,n) => one('select public.friend_blocks($1,$2)',[action,id(n)]);
const inbox = () => one("select public.friend_notifications('list')");
const claim = () => one('select public.pixel_claim_delivery()');
const ack = (lease,ids) => one('select public.pixel_ack_delivery($1,$2::uuid[])',[lease,ids]);
const admin = () => one("select public.admin_pixel('list','test-owner','{}')");
async function asPlayer(n) {
  await db.exec('reset role');
  await one("select set_config('test.uid',$1,false)",[id(n)]);
  await db.exec('set role authenticated');
}

async function apply(path) {
  await db.exec(await readFile(new URL(path,import.meta.url),'utf8'));
}
async function prepare() {
  // Same pre-Friends baseline as setupPixel, without any implicit later migrations.
  const baseline = migrations.filter(name=>name<'20261208');
  assert.equal(baseline.length,6);
  for (const path of ['./fixtures/friends-auth.sql','../preview/schema.sql','./fixtures/friends-schema.sql'])
    await apply(path);
  for (const file of baseline) await apply('../supabase/migrations/'+file);
  for (let n=1;n<=6;n++) {
    await db.query('insert into auth.users(id,email_confirmed_at) values($1,now())',[id(n)]);
    if(n!==6) await db.query(
      "insert into public.community_profiles(user_id,username,display_name,avatar) values($1,$2,$2,'🐾')",
      [id(n),'stage'+n]);
  }
  await db.query("update auth.users set banned_until=now()+interval '1 day' where id=$1",[id(3)]);
  await db.query("insert into private_community.account_admin_state(user_id,blocked_at,blocked_by,block_reason) values($1,now(),'test','test')",[id(4)]);
  await db.query('update auth.users set email_confirmed_at=null where id=$1',[id(5)]);
  const profiles = () => one('select jsonb_agg(to_jsonb(p) order by user_id) from public.community_profiles p');
  const before = await profiles();
  assert.equal(await one("select to_regprocedure('private_community.friend_card(uuid)')"),null);
  assert.equal(await one("select to_regclass('private_community.pixel_events')"),null);
  assert.deepEqual(staging,[...staging].sort());
  for (const file of staging) {
    await apply('../supabase/migrations/'+file);
    console.log('PASS apply',file);
  }
  assert.deepEqual(await profiles(),before);
  for (const absent of ['friend_match_records','friend_notification_preferences','chat_mentions'])
    assert.equal(await one("select to_regclass($1)",['private_community.'+absent]),null);
}

async function permissions() {
  const tables = ['friend_links','friend_games','friend_rooms','friend_notifications',
    'friend_request_cooldowns','friend_blocks','pixel_events','pixel_cells','pixel_players',
    'pixel_moves','pixel_outbox'];
  for (const name of tables) {
    const table = 'private_community.'+name;
    assert.equal(await one('select relrowsecurity from pg_class where oid=$1::regclass',[table]),true,table);
    assert.equal(await one('select count(*)::int from pg_policy where polrelid=$1::regclass',[table]),0,table);
    for(const role of ['anon','authenticated','service_role'])
      assert.equal(await one("select has_table_privilege($1,$2,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')",
        [role,table]),false,role+' '+table);
  }
  const publicRead = ['pixel_board','pixel_stats'];
  const players = ['friends_mvp','friend_notifications','friend_blocks','friend_room','play_friend_move','pixel_place'];
  const server = ['admin_pixel','admin_pixel_cooldown','pixel_claim_delivery','pixel_ack_delivery','pixel_finish_delivery','pixel_stream_current'];
  const names = [...publicRead,...players,...server];
  const {rows} = await db.query(`
    select proname,prosecdef,proconfig,
      has_function_privilege('anon',oid,'EXECUTE') guest,
      has_function_privilege('authenticated',oid,'EXECUTE') player,
      has_function_privilege('service_role',oid,'EXECUTE') server
    from pg_proc where pronamespace='public'::regnamespace and proname=any($1::text[])`,[names]);
  assert.deepEqual(rows.map(f=>f.proname).sort(),names.sort());
  for (const f of rows) {
    const name=f.proname;
    assert.ok(f.prosecdef && f.proconfig?.includes('search_path=""'),name);
    assert.equal(f.guest,publicRead.includes(name),name);
    assert.equal(f.player,publicRead.includes(name)||players.includes(name),name);
    assert.equal(f.server,server.includes(name),name);
  }
  assert.equal(await one("select has_function_privilege('authenticated','private_community.friend_card(uuid)','EXECUTE')"),false);
  console.log('PASS profile preservation, RLS, table ACLs, RPC grants and search paths');
}

async function access() {
  assert.equal(await one('select count(*)::int from private_community.pixel_events'),1);
  await db.exec('set role anon');
  const initial=await board(db);
  const ev=initial.eventId;
  assert.equal(initial.status,'active');
  assert.equal(initial.revision,0);
  assert.equal(initial.size,100);
  assert.equal(initial.palette.length,32);
  assert.equal(initial.cooldown,60);
  assert.equal(initial.canPlay,false);
  assert.deepEqual(initial.cells,[]);
  await assert.rejects(place(db,ev,10),denied);
  await assert.rejects(friend('search','stage1'),denied);
  for (const role of ['anon','authenticated']) {
    await db.exec('reset role;set role '+role);
    for (const op of [claim,()=>ack(id(100),[id(101)]),admin,
      ()=>one('select public.pixel_stream_current()'),
      ()=>one("select public.admin_pixel_cooldown('test','{}')"),
      ()=>one('select count(*) from private_community.pixel_outbox'),
      ()=>db.exec('insert into private_community.pixel_moves default values')])
      await assert.rejects(op(),denied);
  }
  // No uid; then banned, admin-blocked, unconfirmed and missing profile.
  await assert.rejects(place(db,ev,10),refused('PROFILE_REQUIRED'));
  for(const n of [3,4,5,6]) {
    await asPlayer(n);
    assert.equal((await board(db)).canPlay,false);
    await assert.rejects(place(db,ev,10),refused('PROFILE_REQUIRED'));
    await assert.rejects(friend('search','stage1'),refused('PROFILE_REQUIRED'));
  }
  console.log('PASS seed event, anonymous, restricted profiles and server-only operations');
  return ev;
}

async function friends() {
  await asPlayer(1);
  const card = {userId:id(2),username:'stage2',displayName:'stage2',avatar:'🐾'};
  assert.deepEqual(await friend('search','@STAGE2'),[card]);
  assert.equal(await one('select count(*)::int from public.community_profiles'),1);
  for(const n of [3,4,5]) assert.deepEqual(await friend('search','stage'+n),[]);
  const req=await friend('send','stage2');
  await asPlayer(2);
  assert.equal((await inbox()).unread,1);
  assert.equal((await friend('respond',null,req.id,'accept')).status,'accepted');
  assert.equal((await block('block',1)).status,'blocked');
  assert.deepEqual(await friend('friends'),[]);
  assert.equal((await inbox()).unread,0);
  await asPlayer(1);
  assert.deepEqual(await friend('search','stage2'),[]);
  await assert.rejects(friend('invite',null,id(2),null,'games/tic-tac-toe-online.js'),refused('NOT_FOUND'));
  await assert.rejects(block('unblock',2),refused('NOT_FOUND'));
  await asPlayer(2);
  assert.equal((await block('unblock',1)).status,'unblocked');
  await asPlayer(1);
  assert.deepEqual(await friend('friends'),[card]);
  const inv=await friend('invite',null,id(2),null,'games/tic-tac-toe-online.js');
  await asPlayer(2);
  await friend('answer',null,inv.id,'accept');
  assert.equal((await one('select public.friend_room($1)',[inv.id])).revision,0);
  console.log('PASS profile isolation, blocks in both directions, unblock, inbox and room');
}

async function moves(ev) {
  await asPlayer(1);
  // Fail the outbox write inside a disposable transaction. No test DDL survives.
  await db.exec('reset role');
  await assert.rejects(db.transaction(async tx=>{
    await tx.exec('alter table private_community.pixel_outbox add constraint fail_delivery check(false);set local role authenticated');
    await place(tx,ev,50,8,11,1);
  }),{code:'23514',constraint:'fail_delivery'});
  assert.equal((await board(db)).revision,0);
  for (const table of ['players','moves','cells','outbox'])
    assert.equal(await one('select count(*)::int from private_community.pixel_'+table),0);
  await asPlayer(1);
  assert.equal((await place(db,ev,50,8,11,1)).revision,1);
  assert.equal((await place(db,ev,50,8,11,1)).replayed,true);
  await assert.rejects(place(db,ev,50,8,11,2),refused('REQUEST_CONFLICT'));
  await assert.rejects(place(db,ev,51,8,11,2),refused('COOLDOWN'));
  await asPlayer(2);
  assert.equal((await place(db,ev,50,8,11,2)).revision,2);
  const snapshot=await board(db);
  assert.equal(snapshot.revision,2);
  assert.deepEqual(snapshot.cells,[[8,11,2]]);
  const scores=await stats(db,ev);
  assert.deepEqual([scores.players,scores.total,scores.mine],[2,2,1]);
  await db.exec('reset role');
  assert.deepEqual(await one('select array_agg(player order by revision) from private_community.pixel_moves'),[id(1),id(2)]);
  assert.equal(await one('select total=moves and total=revision and revision=2 from private_community.pixel_events'),true);
  await db.exec('set role service_role');
  assert.equal(await one('select public.pixel_stream_current()'),ev);
  assert.equal((await admin())[0].eventId,ev);
  const batch=await claim();
  assert.deepEqual(batch.items.map(x=>[x.body.revision,x.body.cells]),[[1,[[8,11,1]]],[2,[[8,11,2]]]]);
  for(const n of [1,2])assert.ok(!JSON.stringify(batch.items).includes(id(n)));
  const ids=batch.items.map(item=>item.id);
  assert.equal((await claim()).items.length,0);
  assert.equal(await ack(id(100),ids),0);
  assert.equal(await ack(batch.lease,ids),2);
  assert.equal(await ack(batch.lease,ids),0);
  await db.exec('reset role');
  assert.equal(await one('select count(*)::int from private_community.pixel_outbox'),0);
  assert.equal(await one('select count(*)::int from private_community.pixel_moves'),2);
  console.log('PASS outbox failure rollback, idempotency, cooldown, two serial players, lease and ACK');
}

try {
  await prepare();
  await permissions();
  const ev=await access();
  await friends();
  await moves(ev);
} finally {
  await db.close();
}
