// node tests/rooms-db.mjs /absolute/path/to/@electric-sql/pglite/dist/index.js
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {createDatabase} from '../preview/multiplayer/database.mjs';
import {install,alice,bobby,carol,david,unconfirmed,value,room} from './fixtures/rooms.mjs';

const {PGlite}=await import(pathToFileURL(process.argv[2]));
const db=new PGlite();
const one=(sql,args)=>value(db,sql,args);
async function login(id) {
  await db.exec('reset role');
  await one("select set_config('test.uid',$1,false)",[id]);
  await db.exec('set role authenticated');
}
const call=(...args)=>room(...args)(db);
const get=r=>call('get',r.game,{id:r.roomId});
const join=(r,request=randomUUID())=>call('join',r.game,{code:r.code,request});
const answer=(r,action='accept',request=randomUUID())=>call(action,r.game,{id:r.roomId,request});
const block=(action,peer)=>one('select public.friend_blocks($1,$2)',[action,peer]);
const inbox=async()=> (await one("select public.friend_notifications('list')")).items;
const record=()=>one('select public.friend_match_record()');
const read=id=>one('select public.friend_room($1)',[id]);
const move=(id,cell,rev)=>one('select public.play_friend_move($1,$2,$3)',[id,cell,rev]);
const battle=(action,r,fleet=null)=>one('select public.battleship($1,$2,null,$3,$4,$5)',
  [action,r.roomId,randomUUID(),r.revision??null,fleet&&JSON.stringify(fleet)]);
const unavailable={error:'CODE_UNAVAILABLE'};
const limited={error:'RATE_LIMITED'};
const hidden={code:'P0001',message:'NOT_FOUND'};
async function win(r,guest) {
  const id=r.inviteId;
  let board;
  for(const [rev,cell] of [0,3,1,4,2].entries()){
    await login(rev%2?guest:alice);
    board=await move(id,cell,rev);
    assert.equal(board.roomId,r.roomId);
  }
  assert.equal(board.result,'X');
  await assert.rejects(move(id,2,4),/STALE_REVISION/);
  assert.equal((await get(r)).status,'finished');
}

try {
  let old;
  await install(db,async()=>{
    await login(alice);
    const link=await one("select public.friends_mvp('send','bobby')");
    await login(bobby);
    await one("select public.friends_mvp('respond',target=>$1,decision=>'accept')",[link.id]);
    await login(alice);
    const {id}=await one("select public.friends_mvp('invite',target=>$1,game_id=>'games/tic-tac-toe-online.js')",[bobby]);
    await login(bobby);
    await one("select public.friends_mvp('answer',target=>$1,decision=>'accept')",[id]);
    old={game:'xo',roomId:(await read(id)).roomId,inviteId:id};
    await db.exec('reset role');
  });
  for(const role of ['anon','service_role','authenticated']){
    await db.exec('reset role; set role '+role);
    if(role!=='authenticated') await assert.rejects(call('create'),{code:'42501'});
    for(const table of ['room_codes','room_receipts','room_attempts','friend_rooms','battleship_fleets']){
      await assert.rejects(one('select * from private_community.'+table),{code:'42501'});
    }
    await assert.rejects(one("select private_community.allocate_room('xo')"),{code:'42501'});
  }
  await login(unconfirmed);
  await assert.rejects(call('create'),/PROFILE_REQUIRED/);
  await login(alice);
  await assert.rejects(call('create','chess'),/INVALID_REQUEST/);
  await assert.rejects(call('invite','xo',{peer:carol}),hidden);
  await assert.rejects(call('invite','battleship',{peer:carol}),hidden);
  assert.equal((await get(old)).inviteId,old.inviteId);
  await win(old,bobby);
  assert.deepEqual(await record(),{wins:1,losses:0,draws:0});
  console.log('PASS grants, verified profiles, existing X/O board and result after migration');

  for(const game of ['xo','battleship']){
    await login(alice);
    const send=()=>call('invite',game,{peer:bobby,request});
    const request=randomUUID();
    const pending=await send();
    assert.equal(pending.status,'waiting');
    assert.deepEqual(await send(),{...pending,replayed:true});
    await login(carol);
    await assert.rejects(get(pending),hidden);
    await assert.rejects(answer(pending),hidden);
    await login(bobby);
    const event=(await inbox()).find(n=>n.kind==='game_invite'&&n.game===game);
    assert.equal(event.roomId,pending.roomId);
    assert.equal(event.inviteId,pending.inviteId);
    assert.ok(!('code' in event || 'stream' in event));
    const key=randomUUID();
    const accepted=await answer(pending,'accept',key);
    assert.deepEqual(await answer(pending,'accept',key),{...accepted,replayed:true});
    assert.equal(accepted.roomId,event.roomId);
    await login(alice);
    assert.equal((await inbox()).find(n=>n.kind==='game_accepted'&&n.game===game).roomId,event.roomId);
    assert.equal((await get(pending)).seat,1);
    if(game==='xo'){
      await assert.rejects(get(old),hidden);
      assert.notEqual(old.roomId,pending.roomId);
      assert.equal((await read(pending.inviteId)).roomId,pending.roomId);
      await win(pending,bobby);
      assert.equal((await record()).wins,2);
      const next=await call('invite',game,{peer:bobby});
      assert.equal((await answer(next,'cancel')).status,'expired');
      await login(bobby);
      await assert.rejects(answer(next),/ROUND_CLOSED/);
    } else {
      assert.equal((await battle('snapshot',accepted)).status,'placing');
      await battle('cancel',accepted);
      const next=await call('invite',game,{peer:bobby});
      await login(bobby);
      assert.equal((await answer(next,'decline')).status,'cancelled');
    }
  }
  console.log('PASS friend make/accept, exact inbox targets, replacement, cancel and decline');

  await login(alice);
  const request=randomUUID();
  const xo=await call('create','xo',{request});
  assert.match(xo.code,/^[0-9]{6}$/);
  assert.deepEqual(await call('create','xo',{request}),{...xo,replayed:true});
  await assert.rejects(call('create','battleship',{request}),/REQUEST_CONFLICT/);
  assert.deepEqual(await call('create'),limited);
  assert.deepEqual(await join(xo),unavailable);
  await login(carol);
  await assert.rejects(get(xo),hidden);
  assert.deepEqual(await call('join','xo',{id:randomUUID(),code:xo.code}),unavailable);
  assert.deepEqual(await call('join','battleship',{code:xo.code}),unavailable);
  await block('block',alice);
  assert.deepEqual(await join(xo),unavailable);
  await block('unblock',alice);
  const key=randomUUID();
  const joined=await join(xo,key);
  assert.equal(joined.roomId,xo.roomId);
  assert.deepEqual(await join(xo,key),{...joined,replayed:true});
  await assert.rejects(call('join','xo',{code:xo.code,id:xo.roomId,request:key}),/REQUEST_CONFLICT/);
  await assert.rejects(call('join','xo',{code:'invalid',request:key}),/REQUEST_CONFLICT/);
  assert.deepEqual(await join(xo),unavailable);
  assert.equal((await read(joined.inviteId)).mark,'O');
  assert.deepEqual(await one("select public.friends_mvp('friends')"),[]);
  await login(david);
  await assert.rejects(get(xo),hidden);
  await assert.rejects(read(joined.inviteId),hidden);
  await assert.rejects(move(joined.inviteId,0,0),hidden);
  await login(alice);
  assert.ok(!('code' in (await get(xo))));
  assert.equal((await get(xo)).inviteId,joined.inviteId);
  await win(joined,carol);
  assert.equal((await record()).wins,2);
  console.log('PASS code X/O, pin, block, replay, shared engine without friendship or friend score');

  const bs=await call('create','battleship');
  await login(carol);
  const throughLink=()=>call('join',bs.game,{code:bs.code,id:bs.roomId,request:linkKey});
  const linkKey=randomUUID();
  const seat2=await throughLink();
  assert.equal(seat2.status,'placing');
  const own=await battle('auto',seat2);
  await battle('ready',seat2,own);
  await login(david);
  await assert.rejects(battle('snapshot',seat2),hidden);
  await assert.rejects(battle('auto',seat2),hidden);
  await login(alice);
  const seat1=await get(bs);
  assert.equal(seat1.roomId,seat2.roomId);
  const view=await battle('snapshot',seat1);
  assert.deepEqual(view.fleet,[]);
  assert.deepEqual(view.ready,[false,true]);
  assert.equal((await one("select public.battleship('list')")).find(r=>r.id===bs.roomId).fleet,undefined);
  const started=await battle('ready',seat1,await battle('auto',seat1));
  assert.equal(started.status,'playing');
  await login(carol);
  assert.deepEqual((await battle('snapshot',seat2)).fleet,own);
  await battle('resign',{...seat2,revision:started.revision});
  assert.equal((await one("select public.battleship('stats')")).losses,1);
  await block('block',alice);
  await assert.rejects(get(bs),hidden);
  await assert.rejects(throughLink(),hidden);
  await assert.rejects(battle('snapshot',seat2),hidden);
  await login(alice);
  await assert.rejects(get(bs),hidden);
  await login(carol);
  await block('unblock',alice);
  console.log('PASS code Battleship, private committed fleets, reconnect, surrender, stats and block');

  await login(alice);
  const cancelled=await call('create');
  assert.equal((await answer(cancelled,'cancel')).status,'cancelled');
  await login(bobby);
  assert.deepEqual(await join(cancelled),unavailable);
  await login(alice);
  const stale=await call('create');
  await db.exec('reset role');
  await db.query("update private_community.room_codes set expires_at=now()-interval '1 second' where id=$1",[stale.roomId]);
  await login(alice);
  assert.equal((await get(stale)).status,'expired');
  const last=await call('create');
  await answer(last,'cancel');
  assert.deepEqual(await call('create'),limited);
  await login(bobby);
  assert.deepEqual(await join(stale),unavailable);
  for(let i=0;i<8;i++) assert.deepEqual(await call('join','xo',{code:i%2?'000000':'1234'}),unavailable);
  assert.deepEqual(await call('join','battleship',{code:'000000'}),limited);
  await db.exec('reset role');
  assert.equal(await one('select count(*)::int from private_community.room_attempts where actor=$1',[bobby]),10);
  await db.query("update private_community.room_attempts set attempted_at=now()-interval '11 minutes' where actor=$1",[bobby]);
  await login(bobby);
  assert.deepEqual(await call('join','xo',{code:'bad'}),unavailable);
  await db.exec('reset role');
  // Deterministic allocator test, fixture only. Force all retries to collide.
  await db.exec(`begin; create or replace function private_community.room_digits() returns text
    language sql set search_path='' as $$ select code from private_community.room_codes order by created_at limit 1 $$`);
  await login(david);
  await db.exec('savepoint collision');
  await assert.rejects(call('create'),/CODE_BUSY/);
  await db.exec('rollback to savepoint collision');
  await db.exec('reset role');
  await db.query("update private_community.room_codes set expires_at=now()-interval '25 hours' where id=$1",[xo.roomId]);
  await login(david);
  const reused=await call('create');
  assert.ok(reused.code===xo.code && reused.roomId!==xo.roomId);
  await login(bobby);
  assert.deepEqual(await call('join','xo',{id:xo.roomId,code:xo.code}),unavailable);
  assert.equal((await join(reused)).roomId,reused.roomId);
  console.log('PASS cancel, expiry, throttle/reset, creation quota, collision, reuse and stale URL rejection');

  // Removing a guest cascades to their reservations. The surviving host
  // already created five tickets and must not get two free slots back.
  await db.exec('rollback; reset role');
  await db.query('delete from public.community_profiles where user_id=$1',[carol]);
  await login(alice);
  await assert.rejects(get(xo),hidden);
  assert.equal((await call('create')).error,'RATE_LIMITED');
  console.log('PASS host quota survives deletion of the guest profile');
} finally { await db.close(); }

const preview=await createDatabase(process.argv[2]);
try {
  const [a,b]=preview.players;
  const rpc=(p,args)=>preview.rpc(p,'game_room',args);
  const args={p_action:'create',p_game:'xo',p_request:randomUUID()};
  assert.equal((await rpc(a,{...args,actor:b.id})).error.code,'INVALID_REQUEST');
  assert.equal((await rpc(b,{...args,p_action:'join',p_code:123456})).error.code,'INVALID_REQUEST');
  const {data}=await rpc(a,args);
  const result=await rpc(b,{...args,p_request:randomUUID(),p_action:'join',p_code:data.code});
  assert.equal(result.data.roomId,data.roomId);
  assert.equal(result.data.peer,a.id);
  console.log('PASS Preview RPC allowlist and session identity, full local migration chain');
} finally { await preview.close(); }
