// Isolated PG. No service URL, credentials, network provider, or existing database.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {withLocalPostgres} from './fixtures/local-postgres.mjs';
import {install,value,alice,bobby,carol,david,unconfirmed} from './fixtures/rooms.mjs';
import {chessMatch} from '../supabase/functions/site-posts/chess-match.mjs';
await withLocalPostgres(process.argv[2],process.argv[3],async(db,a,b)=>{
  await install(db);
  for (const file of ['20261223000000_native_chess_match','20261224010000_native_chess_admission','20261224011000_native_chess_wakeup']) await db.query(await readFile(new URL('../supabase/migrations/'+file+'.sql',import.meta.url),'utf8'));
  async function as(conn,user){await conn.query('reset role');await conn.query('set role authenticated');await conn.query("select set_config('test.uid',$1,false)",[user]);}
  const room=(c,action,{id,peer,code,request=action==='get'?null:randomUUID(),control}={})=>value(c,'select public.chess_room($1,$2,$3,$4,$5,$6,$7)',[action,'chess',id,peer,code==null?null:JSON.stringify(code),request,control]);
  const home=c=>value(c,'select public.chess_home()'),inbox=c=>value(c,'select public.chess_invitations()');
  const move=(actor,args)=>chessMatch(args,actor,async(name,params)=>{
    try{return {data:await value(db,'select public.'+name+'('+Object.keys(params).map((_,i)=>'$'+(i+1)).join(',')+')',Object.values(params))};}
    catch(e){return {error:{message:e.message}};}
  },(body,status)=>({body,status}));
  await as(a,unconfirmed);await assert.rejects(room(a,'create'),/PROFILE_REQUIRED/);
  await as(a,alice);assert.equal((await home(a)).room,null);
  const req=randomUUID(),r=await room(a,'create',{control:'3+2',request:req});
  assert.match(r.code,/^\d{6}$/);assert.equal(r.seat,1);assert.equal((await room(a,'create',{control:'3+2',request:req})).replayed,true);
  assert.equal((await home(a)).room.roomId,r.roomId);
  await as(a,carol);await as(b,bobby);await assert.rejects(room(a,'get',{id:r.roomId}),/NOT_FOUND/);
  assert.equal((await room(a,'join',{code:Number(r.code)})).error,'CODE_UNAVAILABLE');
  const [one,two]=await Promise.all([room(a,'join',{id:r.roomId,code:r.code}),room(b,'join',{id:r.roomId,code:r.code})]);
  assert.deepEqual([one.status??one.error,two.status??two.error].sort(),['CODE_UNAVAILABLE','playing']);
  const black=one.status?carol:bobby;
  await as(a,alice);assert.equal((await room(a,'get',{id:r.roomId})).code,undefined);
  let current=await move(alice,{action:'move',room:r.roomId,revision:2,from:'e2',to:'e4'});
  assert.equal(current.status,200);assert.equal(current.body.data.clock.w<=182000,true);
  assert.equal((await move(black,{action:'snapshot',room:r.roomId})).body.data.moves[0],'e4');
  assert.equal((await move(black,{action:'resign',room:r.roomId,revision:3})).body.data.result,'1-0');
  assert.equal((await home(a)).room.status,'finished');assert.equal((await home(a)).rating,1212);
  console.log('PASS code creation/replay, two-client race, canonical server move, reload, resignation and native Elo');
  await db.query('insert into private_community.friend_links(sender,recipient,accepted_at) values($1,$2,now())',[alice,david]);
  await as(b,david);assert.equal(await value(b,'select count(*)::int from public.chess_wakeups'),0);const fr=await room(a,'invite',{peer:david,control:'10+0'});
  assert.equal(await value(b,'select player from public.chess_wakeups'),david);assert.equal(await value(b,'select count(*)::int from public.chess_wakeups'),1);assert.ok(fr.inviteId);assert.equal(fr.code,undefined);assert.equal((await inbox(b))[0].username,'alice');
  const notices=await value(b,"select public.chess_friend_notifications('list')");
  assert.ok(notices.items.some(item=>item.game==='chess'&&item.roomId===fr.roomId&&item.inviteId===fr.inviteId));
  const reserved=await value(db,'select code from private_community.room_codes where id=$1',[fr.roomId]);
  assert.equal((await room(b,'join',{id:fr.roomId,code:reserved})).error,'CODE_UNAVAILABLE');
  assert.equal((await home(b)).room,null);assert.equal((await room(b,'get',{id:fr.roomId})).status,'waiting');
  await assert.rejects(room(a,'accept',{id:fr.roomId}),/NOT_FOUND/);
  const accept=randomUUID();assert.equal((await room(b,'accept',{id:fr.roomId,request:accept})).status,'playing');
  assert.ok((await room(b,'accept',{id:fr.roomId,request:accept})).replayed);
  assert.deepEqual(await inbox(b),[]);assert.equal((await move(david,{action:'snapshot',room:fr.roomId})).body.data.via,'friend');
  await value(b,"select public.friend_blocks('block',$1)",[alice]);
  await assert.rejects(room(b,'get',{id:fr.roomId}),/NOT_FOUND/);
  await value(b,"select public.friend_blocks('unblock',$1)",[alice]);
  await assert.rejects(room(b,'accept',{id:fr.roomId,request:accept}),/NOT_FOUND/);
  console.log('PASS friend inbox, explicit admission, no code for invitations, replay, block/unblock does not restore access');
  await as(a,alice);await as(b,david);
  let pending=await room(a,'invite',{peer:david});assert.equal((await room(b,'decline',{id:pending.roomId})).status,'declined');
  pending=await room(a,'create');assert.equal((await room(a,'cancel',{id:pending.roomId})).status,'cancelled');
  pending=await room(a,'create');await db.query("update private_community.room_codes set expires_at=clock_timestamp()-interval '1 second' where id=$1",[pending.roomId]);
  assert.equal((await room(a,'get',{id:pending.roomId})).status,'expired');
  assert.equal((await room(b,'join',{code:pending.code})).error,'CODE_UNAVAILABLE');
  await b.query('reset role');await b.query('set role anon');await assert.rejects(room(b,'create'),/permission denied/);
  console.log('PASS decline, cancellation, code expiry and guest role denied');
});
