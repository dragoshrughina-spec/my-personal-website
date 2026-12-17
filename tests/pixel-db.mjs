// node tests/pixel-db.mjs <absolute-pglite-dist/index.js>
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { board, id, place, scalar, setupPixel, stats } from './fixtures/pixel.mjs';

const { PGlite } = await import(pathToFileURL(process.argv[2]).href);
const db = new PGlite();
const one = (...args) => scalar(db,...args);
const owner = 'synthetic-owner';
const admin = (action,args={},actor=owner) => one(
  'select public.admin_pixel(p_actor => $1,p_args => $2,p_action => $3)', [actor,JSON.stringify(args),action]);
async function asUser(n) {
  await db.exec('reset role');
  await one("select set_config('test.uid',$1,false)",[id(n)]);
  await db.exec('set role authenticated');
}
const roleOwner = () => db.exec('reset role; set role service_role');
const denied = {code:'42501'};
const refused = message => ({code:'P0001',message});

try {
  await setupPixel(db);
  assert.equal(await one("select count(*)::int from pg_class where relname like 'pixel_%' and relkind='r' and relrowsecurity"),5);
  await db.exec('set role anon');
  const start = await board(db);
  const ev = start.eventId;
  assert.equal(start.size,100);
  assert.equal(start.cooldown,60);
  assert.equal(start.palette.length,32);
  assert.equal(new Set(start.palette).size,32);
  assert.equal(start.canPlay,false);
  assert.deepEqual(start.cells,[]);
  assert.deepEqual(await stats(db,ev),{players:0,total:0,mine:0,place:null,leaders:[]});
  await assert.rejects(place(db,ev,1),denied);
  await assert.rejects(admin('list'),denied);
  await db.exec('reset role; set role authenticated');
  await assert.rejects(place(db,ev,1),refused('PROFILE_REQUIRED'));
  await db.exec(`reset role;
    insert into private_community.account_admin_state(user_id,blocked_at,blocked_by,block_reason)
      values('${id(4)}',now(),'qa','synthetic');
    update auth.users set banned_until=now()+interval '1 day' where id='${id(5)}';
    update auth.users set email_confirmed_at=null where id='${id(6)}'`);
  for (const n of [4,5,6,7]) {
    await asUser(n);
    assert.equal((await board(db,ev)).canPlay,false);
    await assert.rejects(place(db,ev,1),refused('PROFILE_REQUIRED'));
  }
  await asUser(1);
  for (const table of ['events','moves','players','cells','outbox']) {
    await assert.rejects(db.query('select * from private_community.pixel_'+table),denied);
    await assert.rejects(db.query('insert into private_community.pixel_'+table+' default values'),denied);
  }
  await assert.rejects(admin('pause',{eventId:ev,confirm:true}),denied);
  for (const [x,y] of [[-1,0],[0,-1],[100,1],[1,100],[null,1]]) {
    await assert.rejects(place(db,ev,1,x,y),refused('INVALID_CELL'));
  }
  for (const color of [-1,32,null]) await assert.rejects(place(db,ev,1,0,0,color),refused('INVALID_COLOR'));
  await assert.rejects(place(db,id(99),1),refused('NOT_FOUND'));
  const first = await place(db,ev,1,99,99,31);
  assert.equal(first.revision,1);
  assert.equal(first.replayed,false);
  assert.deepEqual(await place(db,ev,1,99,99,31),{...first,replayed:true});
  await assert.rejects(place(db,ev,1,0,0,31),refused('REQUEST_CONFLICT'));
  await assert.rejects(place(db,ev,2),refused('COOLDOWN'));
  assert.equal((await board(db,ev)).nextAt,first.nextAt);
  await asUser(2);
  assert.equal((await board(db,ev)).nextAt,null);
  await place(db,ev,1,99,99,0);
  await asUser(3);
  await place(db,ev,1,2,3,4);
  const delta = await board(db,ev,1);
  assert.equal(delta.full,false);
  assert.equal(delta.revision,3);
  assert.deepEqual(delta.cells.sort(),[[2,3,4],[99,99,0]].sort());
  assert.deepEqual((await board(db,ev,3)).cells,[]);
  assert.equal((await board(db,ev,5)).full,true);
  assert.equal((await board(db,null,2)).full,true);
  const results = await stats(db,ev);
  assert.deepEqual([results.total,results.players,results.mine,results.place],[3,3,1,1]);
  assert.equal(results.leaders.length,3);
  assert.deepEqual(Object.keys(results.leaders[0]).sort(),['avatar','place','score','username']);
  assert.equal((await stats(db,ev,1)).leaders.length,1);
  await assert.rejects(stats(db,ev,101),refused('INVALID_LIMIT'));
  console.log('PASS guest, RLS, profile restrictions, bounds, replay, cooldown, redacted stats and reconnect');

  await roleOwner();
  const config = {title:'Synthetic',size:50,palette:['#112233','#abcdef'],cooldown:60};
  const confirmed = {eventId:ev,confirm:true};
  const undo = revisions => admin('undo',{...confirmed,revisions});
  await assert.rejects(admin('list',{},''),denied);
  await assert.rejects(admin('pause',{eventId:ev}),refused('CONFIRM_REQUIRED'));
  await assert.rejects(admin('create',config),refused('EVENT_EXISTS'));
  await assert.rejects(admin('archive',confirmed),refused('INVALID_STATE'));
  for (const bad of [{size:99},{cooldown:0},{cooldown:86401},{palette:['#123456','bad']},
    {palette:['#ABCDEF','#abcdef']},{title:''}]) {
    await assert.rejects(admin('create',{...config,...bad}),refused('INVALID_CONFIG'));
  }
  assert.equal((await admin('pause',confirmed)).status,'paused');
  await asUser(1);
  await assert.rejects(place(db,ev,3),refused('EVENT_PAUSED'));
  assert.equal((await board(db,ev)).canPlay,false);
  await roleOwner();
  assert.equal((await admin('resume',confirmed)).status,'active');
  const history = await admin('history',{eventId:ev,before:3});
  assert.deepEqual(history.map(m=>m.revision),[2,1]);
  for (const bad of [[],[2,2],[2,4],[null],Array(21).fill(1)]) {
    await assert.rejects(undo(bad),refused('INVALID_UNDO'));
  }
  assert.equal((await undo([2])).revision,6);
  await asUser(2);
  assert.deepEqual((await board(db,ev,3)).cells,[[99,99,31]]);
  assert.equal((await stats(db,ev)).mine,0);
  assert.equal((await place(db,ev,1,99,99,0)).replayed,true);
  await assert.rejects(place(db,ev,5),refused('COOLDOWN'));
  await roleOwner();
  await assert.rejects(undo([1,2]),refused('INVALID_UNDO'));
  await undo([1,3]);
  assert.ok((await admin('history',{eventId:ev})).every(move=>move.undone));
  await asUser(1);
  assert.deepEqual((await board(db,ev,6)).cells.sort(),[[2,3,-1],[99,99,-1]].sort());
  assert.deepEqual((await board(db,ev)).cells,[]);
  assert.deepEqual(await stats(db,ev),{players:0,total:0,mine:0,place:null,leaders:[]});
  await roleOwner();
  await admin('finish',confirmed);
  await asUser(1);
  await assert.rejects(place(db,ev,2),refused('EVENT_CLOSED'));
  await roleOwner();
  await admin('archive',confirmed);
  await assert.rejects(undo([1]),refused('INVALID_STATE'));
  await asUser(1);
  assert.equal(await board(db),null);
  console.log('PASS owner transitions, history, invalid batches, undo, tombstones and score reconciliation');

  for (const size of [50,200]) {
    await roleOwner();
    const {eventId} = await admin('create',{...config,size});
    await asUser(1);
    assert.equal((await board(db)).size,size);
    await place(db,eventId,1,size-1,size-1,0);
    await roleOwner();
    await admin('finish',{eventId,confirm:true});
    await admin('archive',{eventId,confirm:true});
    await asUser(1);
    const archived = await board(db,eventId);
    assert.equal(archived.status,'archived');
    assert.deepEqual(archived.cells,[[size-1,size-1,0]]);
  }
  await roleOwner();
  assert.equal((await admin('list')).length,3);
  await db.exec('reset role');
  assert.equal(await one("select count(*)::int from private_community.admin_audit_log where actor_id=$1 and action_key like 'pixel.%'",[owner]),12);
  await db.exec("alter table private_community.admin_audit_log add constraint synthetic_fail check (action_key<>'pixel.create') not valid");
  await roleOwner();
  await assert.rejects(admin('create',config),{code:'23514'});
  assert.equal((await admin('list')).length,3);
  console.log('PASS 50/100/200 boards, immutable archives, owner audit and rollback on audit failure');
} finally {
  await db.close();
}
