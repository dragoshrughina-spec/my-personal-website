// Actual Postgres rooms + separate Edge requests and independent sessions, no remote service.
// Optional absolute CHESS_CANDIDATE_MODULE exercises the packaged Edge code itself.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {isAbsolute} from 'node:path';
import {pathToFileURL} from 'node:url';
import {withLocalPostgres} from './fixtures/local-postgres.mjs';
import {install,value,alice,bobby,carol} from './fixtures/rooms.mjs';
import {Chess} from '../js/vendor/chess-1.4.0.mjs';
const alt=process.env.CHESS_CANDIDATE_MODULE;if(alt)assert.ok(isAbsolute(alt));
const {chessMatch}=await import(alt?pathToFileURL(alt):'../supabase/functions/site-posts/chess-match.mjs');
await withLocalPostgres(process.argv[2],process.argv[3],async(admin,a,b)=>{
  await install(admin);
  await admin.query(await readFile(new URL('../supabase/migrations/20261223000000_native_chess_match.sql',import.meta.url),'utf8'));
  const create=async()=>{const id=randomUUID();await value(admin,'select private_community.chess_start($1,$2,$3,$4)',[id,alice,bobby,'5+0']);return id;};
  await a.query('set role service_role');await b.query('set role service_role');
  const call=(db,actor,id,action,revision,extra={},hook)=>chessMatch({action,room:id,...(revision==null?{}:{revision}),...extra},actor,async(name,args)=>{
    if(name==='chess_server_commit')await hook?.();
    try{return{data:await value(db,'select public.'+name+'('+Object.values(args).map((_,i)=>'$'+(i+1)).join(',')+')',Object.values(args))};}
    catch(e){if(e.code!=='P0001')throw e;return{error:{message:e.message}};}
  },(body,status)=>({body,status}));
  const ok=async p=>{const r=await p;assert.equal(r.status,200,JSON.stringify(r));return r.body.data;};
  const denied=async(p,status=409)=>assert.equal((await p).status,status);
  const state=room=>value(admin,'select state from private_community.chess_matches where id=$1',[room]);
  const count=room=>value(admin,'select count(*)::int from private_community.chess_results where match_id=$1',[room]);
  const snapshot=(who,id)=>ok(call(a,who,id,'snapshot'));
  const game=await create();
  await denied(call(a,carol,game,'offer_draw',2),404);
  await denied(call(a,alice,game,'offer_draw',2,{actor:bobby}),400);
  await denied(call(a,alice,game,'offer_draw',undefined),400);
  await denied(call(a,bobby,game,'accept_draw',2));await denied(call(a,bobby,game,'decline_draw',2));
  assert.equal((await snapshot(alice,game)).canOfferDraw,true);
  const before=await state(game);
  await admin.query("update private_community.chess_matches set state=jsonb_set(state,'{since}',to_jsonb((state->>'since')::bigint-11000)) where id=$1",[game]);
  let s=await ok(call(a,alice,game,'offer_draw',2));assert.equal(s.drawOffer,'w');assert.equal(s.canOfferDraw,false);
  await denied(call(a,alice,game,'move',2,{from:'e2',to:'e4'}));
  const running=await state(game);assert.equal(running.since,before.since-11000);assert.deepEqual(running.clock,before.clock);assert.ok(s.clock.w<=289000);
  await denied(call(a,alice,game,'accept_draw',3));await denied(call(a,alice,game,'decline_draw',3));
  await denied(call(b,bobby,game,'offer_draw',3));await denied(call(b,bobby,game,'accept_draw',2));
  s=await ok(call(b,bobby,game,'decline_draw',3));assert.equal(s.drawOffer,null);
  assert.equal((await state(game)).since,running.since);assert.deepEqual((await state(game)).clock,before.clock);
  await denied(call(a,alice,game,'offer_draw',4));assert.equal((await snapshot(alice,game)).canOfferDraw,false);
  assert.equal((await snapshot(bobby,game)).canOfferDraw,true);
  await ok(call(b,bobby,game,'offer_draw',4));
  await denied(call(a,alice,game,'move',5,{from:'e2',to:'e5'}));assert.equal((await snapshot(alice,game)).drawOffer,'b');
  s=await ok(call(a,alice,game,'move',5,{from:'e2',to:'e4'}));assert.equal(s.drawOffer,null);assert.equal(s.canOfferDraw,true);
  s=await ok(call(b,bobby,game,'offer_draw',6));assert.equal(s.drawOffer,'b');
  s=await ok(call(b,bobby,game,'move',7,{from:'e7',to:'e5'}));assert.equal(s.drawOffer,'b');
  assert.equal(await count(game),0);
  console.log('PASS confirmed seats, stale revision, quota per seat/ply, clocks keep running, only legal opponent move declines');
  await admin.query('insert into private_community.chess_scores(player,rating) values($1,1400),($2,1000)',[alice,bobby]);
  const barrier=()=>{let n=0,letGo;const gate=new Promise(r=>letGo=r);return async()=>{if(++n===2)letGo();await gate;};};
  let ready=barrier();
  const finish=await Promise.all([call(a,alice,game,'accept_draw',8,{},ready),call(b,alice,game,'accept_draw',8,{},ready)]);
  assert.deepEqual(finish.map(x=>x.status).sort(),[200,409]);const done=await snapshot(alice,game);
  assert.equal(done.status,'done');assert.equal(done.reason,'agreement');assert.equal(done.drawOffer,null);assert.equal(done.canOfferDraw,false);
  assert.equal(done.result,'1/2-1/2');assert.equal(done.rating,1390);assert.equal((await snapshot(bobby,game)).rating,1010);
  const history=new Chess();history.loadPgn(done.pgn);assert.equal(history.getHeaders().Result,'1/2-1/2');assert.equal(history.fen(),done.fen);
  assert.equal(await count(game),1);assert.equal(await value(admin,'select sum(games)::int from private_community.chess_scores'),2);
  await denied(call(b,bobby,game,'offer_draw',done.revision));assert.equal(await count(game),1);
  console.log('PASS offer survives offering player’s next move; opposite seat agrees once, correct PGN and unequal-rating Elo settlement');
  const concurrent=await create();await ok(call(a,alice,concurrent,'offer_draw',2));ready=barrier();
  const race=await Promise.all([call(a,bobby,concurrent,'accept_draw',3,{},ready),call(b,alice,concurrent,'resign',3,{},ready)]);
  assert.deepEqual(race.map(x=>x.status).sort(),[200,409]);assert.equal(await count(concurrent),1);
  const last=await snapshot(bobby,concurrent);assert.ok(['agreement','resignation'].includes(last.reason));assert.equal(last.drawOffer,null);
  const timed=await create();await ok(call(a,alice,timed,'offer_draw',2));
  await admin.query("update private_community.chess_matches set state=jsonb_set(state,'{since}','0') where id=$1",[timed]);
  const expired=await ok(call(b,bobby,timed,'accept_draw',3));assert.equal(expired.reason,'time');assert.equal(expired.result,'0-1');assert.equal(await count(timed),1);
  console.log('PASS racing resignation vs agreement remains terminal exactly once; server flag fall wins over late acceptance');
  const blocked=await create();await ok(call(a,alice,blocked,'offer_draw',2));
  await denied(call(b,bobby,blocked,'accept_draw',3,{},async()=>{
    await admin.query('begin');await value(admin,"select set_config('test.uid',$1,true)",[alice]);
    await value(admin,"select public.friend_blocks('block',$1)",[bobby]);await admin.query('commit');
  }),404);
  assert.equal(await count(blocked),0);await denied(call(a,bobby,blocked,'snapshot'),404);
  console.log('PASS pending negotiation gives no access or settlement after a participant blocks');

});
