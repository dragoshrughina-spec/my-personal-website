// Offline contract acceptance: two independent Edge calls backed by actual PostgreSQL sessions.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {withLocalPostgres} from './fixtures/local-postgres.mjs';
import {install,alice,bobby,carol,unconfirmed,value} from './fixtures/rooms.mjs';
import {chessMatch} from '../supabase/functions/site-posts/chess-match.mjs';
import {Chess} from '../js/vendor/chess-1.4.0.mjs';

await withLocalPostgres(process.argv[2],process.argv[3],async(admin,a,b)=>{
  await install(admin);
  await admin.query(await readFile(new URL('../supabase/migrations/20261223000000_native_chess_match.sql',import.meta.url),'utf8'));
  const create=(w=alice,bl=bobby)=>{const id=randomUUID();return value(admin,'select private_community.chess_start($1,$2,$3,$4)',[id,w,bl,'5+0']).then(()=>id);};
  const room=await create();
  await assert.rejects(create(alice,unconfirmed),/UNAVAILABLE/);
  for(const role of ['anon','authenticated','service_role']){
    await a.query('set role '+role);
    await assert.rejects(a.query('select * from private_community.chess_scores'),/permission denied/);
    await assert.rejects(a.query('select private_community.chess_start($1,$2,$3,$4)',[randomUUID(),alice,bobby,'3+2']),/permission denied/);
    if(role!=='service_role')for(const fn of ['read','commit']){
      const last=fn==='commit'?',2, null':'';
      await assert.rejects(a.query('select public.chess_server_'+fn+'($1,$2'+last+')',[room,alice]),/permission denied/);
    }
    await a.query('reset role');
  }
  await a.query('set role service_role');await b.query('set role service_role');
  const call=(db,u,args,hook)=>chessMatch(args,u,async(name,params)=>{
    if(name==='chess_server_commit')await hook?.();
    try{return {data:await value(db,'select public.'+name+'('+Object.values(params).map((_,i)=>'$'+(i+1)).join(',')+')',Object.values(params))};}
    catch(e){if(e.code!=='P0001')throw e;return {error:{message:e.message}};}
  },(body,status)=>({body,status}));
  const read=(id,u=alice)=>call(a,u,{action:'snapshot',room:id});
  const ply=(db,u,id,rev,from,to,hook)=>call(db,u,{room:id,action:'move',revision:rev,from,to},hook);
  assert.equal((await read(room,carol)).status,404);
  assert.equal((await call(a,alice,{room,action:'snapshot',result:'1-0'})).status,400);
  assert.equal((await ply(b,bobby,room,2,'e7','e5')).status,409);
  assert.equal((await ply(a,alice,room,2,'f2','f5')).status,409);
  console.log('PASS private ACL, confirmed profiles, membership, supported payloads and legal turns');
  // Race different legal white moves based on exactly the same snapshot. No stale reset or double move.
  let reached=0,release;const shared=new Promise(r=>{release=r;});
  const wait=async()=>{if(++reached===2)release();await shared;};
  const race=await Promise.all([ply(a,alice,room,2,'f2','f3',wait),ply(b,alice,room,2,'f2','f4',wait)]);
  assert.deepEqual(race.map(x=>x.status).sort(),[200,409]);
  assert.equal((await read(room)).body.data.revision,3);
  await ply(b,bobby,room,3,'e7','e5');await ply(a,alice,room,4,'g2','g4');
  reached=0;let unlock;const gate=new Promise(r=>{unlock=r;});
  const finish=async()=>{if(++reached===2)unlock();await gate;};
  const done=await Promise.all([ply(a,bobby,room,5,'d8','h4',finish),ply(b,bobby,room,5,'d8','h4',finish)]);
  assert.deepEqual(done.map(x=>x.status).sort(),[200,409]);
  const white=(await read(room)).body.data,black=(await read(room,bobby)).body.data;
  assert.equal(white.result,'0-1');assert.equal(black.reason,'mate');
  assert.equal(white.rating,1188);assert.equal(black.rating,1212);const board=new Chess();board.loadPgn(white.pgn);
  assert.equal(board.fen(),white.fen);assert.ok(board.isCheckmate());
  assert.equal(await value(admin,'select count(*)::int from private_community.chess_results'),1);
  assert.equal(await value(admin,'select sum(games)::int from private_community.chess_scores'),2);
  console.log('PASS independent worker CAS, terminal retry, four-ply mate, single Elo settlement and replayable PGN');
  const time=await create();await admin.query("update private_community.chess_matches set state=jsonb_set(state,'{since}',to_jsonb(0::bigint)) where id=$1",[time]);
  const flag=await ply(a,alice,time,2,'e2','e4');assert.equal(flag.status,200);assert.equal(flag.body.data.reason,'time');
  console.log('PASS late move commits server timeout, never client clock');
  const denied=await create();
  // Block between read and commit even if the block is later lifted.
  const block=async()=>{await admin.query('begin');await value(admin,"select set_config('test.uid',$1,true)",[bobby]);
    await value(admin,"select public.friend_blocks('block',$1)",[alice]);await admin.query('commit');};
  const interleaved=await ply(a,alice,denied,2,'e2','e4',block);
  assert.equal(interleaved.status,404);assert.equal(await value(admin,'select revision from private_community.chess_matches where id=$1',[denied]),2);
  await admin.query('begin');await value(admin,"select set_config('test.uid',$1,true)",[bobby]);await value(admin,"select public.friend_blocks('unblock',$1)",[alice]);await admin.query('commit');
  assert.equal((await read(denied)).status,404);console.log('PASS block between read/write, no revival after unblock');
});
