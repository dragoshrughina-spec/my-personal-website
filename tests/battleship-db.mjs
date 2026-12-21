// node tests/battleship-db.mjs /path/to/@electric-sql/pglite/dist/index.js
// Disposable PostgreSQL. All game actions go through the authenticated RPC.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {migrations} from './fixtures/friends-migrations.mjs';

const {PGlite}=await import(pathToFileURL(process.argv[2]));
const db=new PGlite();
const [a,b,c]=[1,2,3].map(()=>randomUUID());
const sql=async(file)=>db.exec(await readFile(new URL('../'+file,import.meta.url),'utf8'));
const one=async(query,args=[])=>Object.values((await db.query(query,args)).rows[0])[0];
async function login(id){
  await db.exec('reset role');
  await one("select set_config('test.uid',$1,false)",[id]);
  await db.exec('set role authenticated');
}
const rpc=(action,{room,peer,request,revision,fleet,x,y}={})=>one(
  'select public.battleship($1,$2,$3,$4,$5,$6,$7,$8)',
  [action,room,peer,request,revision,JSON.stringify(fleet),x,y].map(v=>v??null));
const write=(action,state,extra={})=>rpc(action,{
  room:state?.id,revision:state?.revision,request:randomUUID(),...extra
});
const snapshot=id=>rpc('snapshot',{room:id});
const invite=()=>write('create',null,{peer:b});
const fail=message=>({code:'P0001',message});
const hidden=fail('NOT_FOUND');
const denied={code:'42501'};
const seats=[null,a,b];
const rowFleet=[[0,0,4],[5,0,3],[0,2,3],[4,2,2],[7,2,2],[0,4,2],[3,4,1],[5,4,1],[7,4,1],[9,4,1]]
  .map(([x,y,length])=>({x,y,length,axis:'H'}));
const fleets=[null,rowFleet,rowFleet.map(({x,y,length})=>({x:y,y:x,length,axis:'V'}))];
function cells({x,y,axis,length}){
  return Array.from({length},(_,i)=>({x:x+(axis==='H'?i:0),y:y+(axis==='V'?i:0)}));
}
function checkFleet(fleet){
  assert.deepEqual(fleet.map(s=>s.length).sort(),[1,1,1,1,2,2,2,3,3,4]);
  const occupied=[];
  for(const ship of fleet){
    assert.ok(['H','V'].includes(ship.axis));
    for(const {x,y} of cells(ship)){
      assert.ok(Number.isInteger(x)&&Number.isInteger(y)&&x>=0&&y>=0&&x<10&&y<10);
      assert.ok(occupied.every(p=>Math.max(Math.abs(p.x-x),Math.abs(p.y-y))>1));
    }
    occupied.push(...cells(ship));
  }
}
const summary=['id','status','seat','peer','username','revision','turn','winner','expiresAt'];
function checkView(state,own){
  assert.deepEqual(Object.keys(state).sort(),[...summary,'stream','ready','fleet','shots'].sort());
  assert.deepEqual(state.fleet,own);
  for(const shot of state.shots) assert.deepEqual(Object.keys(shot).sort(),['outcome','seat','x','y']);
}
async function startRound(){
  await login(a);
  const invitation=await invite();
  await login(b);
  const placing=await write('accept',invitation);
  await write('ready',placing,{fleet:fleets[2]});
  await login(a);
  return write('ready',await snapshot(placing.id),{fleet:fleets[1]});
}

try {
  for(const file of ['tests/fixtures/friends-auth.sql','preview/schema.sql','tests/fixtures/friends-schema.sql']) await sql(file);
  for(const file of [...migrations,'20261220010000_battleship.sql']) await sql('supabase/migrations/'+file);
  for(const [id,name] of [[a,'alice'],[b,'bobby'],[c,'carol']]){
    await db.query('insert into auth.users(id,email_confirmed_at) values($1,now())',[id]);
    await db.query("insert into public.community_profiles(user_id,username,display_name,avatar) values ($1,$2,$2,'🐾')",[id,name]);
  }
  const tables=(await db.query(`select relname,relrowsecurity from pg_class where relnamespace='private_community'::regnamespace
    and relkind='r' and relname like 'battleship_%'`)).rows;
  assert.ok(tables.length>0);
  for(const role of ['anon','service_role','authenticated']){
    await db.exec('reset role; set role '+role);
    if(role!=='authenticated') await assert.rejects(rpc('list'),denied);
    for(const table of tables){
      assert.equal(table.relrowsecurity,true);
      await assert.rejects(db.query('select * from private_community.'+table.relname),denied);
      await assert.rejects(db.query('insert into private_community.'+table.relname+' default values'),denied);
    }
  }

  await login(a);
  await assert.rejects(invite(),hidden);
  const link=await one("select public.friends_mvp('send','bobby')");
  await assert.rejects(invite(),hidden);
  await login(b);
  await one("select public.friends_mvp('respond',target=>$1,decision=>'accept')",[link.id]);
  await login(a);
  const create={peer:b,request:randomUUID()};
  const waiting=await rpc('create',create);
  assert.equal(waiting.status,'waiting');
  assert.equal(waiting.seat,1);
  assert.equal(waiting.peer,b);
  assert.equal((await rpc('create',create)).id,waiting.id);
  await assert.rejects(invite(),fail('INVITE_PENDING'));
  await assert.rejects(write('accept',waiting),{code:'P0001'});
  await login(c);
  assert.deepEqual(await rpc('list'),[]);
  await assert.rejects(snapshot(waiting.id),hidden);
  await assert.rejects(snapshot(randomUUID()),hidden);
  await assert.rejects(write('accept',waiting),hidden);
  await login(b);
  const inbox=async()=> (await one("select public.friend_notifications('list')")).items;
  assert.equal((await inbox()).filter(i=>i.kind==='game_invite').length,1);
  await one("select public.friend_notification_settings(true,false)");
  const placing=await write('accept',waiting);
  assert.equal(placing.status,'placing');
  assert.equal(placing.seat,2);
  assert.equal(placing.peer,a);
  checkView(placing,[]);
  for(let i=0;i<12;i++) checkFleet(await rpc('auto',{room:placing.id}));
  assert.deepEqual(await snapshot(placing.id),placing);
  const badFirst=patch=>[{...rowFleet[0],...patch},...rowFleet.slice(1)];
  for(const fleet of [[],{},rowFleet.slice(1),badFirst({length:3}),badFirst({hit:true}),badFirst({axis:'D'}),
    badFirst({x:-1}),badFirst({x:7}),badFirst({x:0.2}),badFirst({x:'0'}),badFirst({y:null}),
    badFirst({x:5}),badFirst({x:1}),[...rowFleet.slice(0,-1),{...rowFleet[9],x:8,y:5}]]){
    await assert.rejects(write('ready',placing,{fleet}),fail('INVALID_FLEET'));
  }
  const submission={fleet:fleets[2],request:randomUUID()};
  const ready=await write('ready',placing,submission);
  checkView(ready,fleets[2]);
  assert.deepEqual(await write('ready',placing,submission),{...ready,replayed:true});
  await assert.rejects(write('ready',placing,{...submission,fleet:fleets[1]}),fail('REQUEST_CONFLICT'));
  await assert.rejects(write('ready',ready,{fleet:fleets[1]}),{code:'P0001'});
  await login(a);
  assert.equal((await inbox()).filter(i=>i.kind==='game_accepted').length,1);
  const other=await snapshot(placing.id);
  checkView(other,[]);
  assert.deepEqual(other.ready,[false,true]);
  const list=await rpc('list');
  assert.equal(list.length,1);
  assert.deepEqual(Object.keys(list[0]).sort(),[...summary].sort());
  let state=await write('ready',placing,{fleet:fleets[1]}); // Both started from the same snapshot.
  assert.equal(state.status,'playing');
  assert.ok([1,2].includes(state.turn));
  checkView(state,fleets[1]);
  console.log('PASS Battleship grants/RLS, accepted friends, private setup, placement validation and auto placement');

  const loser=state.turn, winner=3-loser;
  await login(c);
  await assert.rejects(write('shoot',state,{x:0,y:0}),hidden);
  await login(seats[winner]);
  await assert.rejects(write('shoot',state,{x:0,y:0}),fail('NOT_YOUR_TURN'));
  await login(seats[loser]);
  for(const [x,y] of [[10,0],[0,-1],[0,null]]) await assert.rejects(write('shoot',state,{x,y}),fail('INVALID_CELL'));
  const miss={x:9,y:9,request:randomUUID()};
  const afterMiss=await write('shoot',state,miss);
  assert.deepEqual(afterMiss.shots,[{seat:loser,x:9,y:9,outcome:'miss'}]);
  assert.equal(afterMiss.turn,winner);
  assert.deepEqual(await write('shoot',state,miss),{...afterMiss,replayed:true});
  await assert.rejects(write('shoot',state,{...miss,x:8}),fail('REQUEST_CONFLICT'));
  await login(seats[winner]);
  await assert.rejects(write('shoot',state,{x:0,y:0}),fail('STALE_REVISION'));
  state=afterMiss;
  for(const ship of fleets[loser]){
    for(const [i,cell] of cells(ship).entries()){
      const before=state, request=randomUUID();
      state=await write('shoot',before,{...cell,request});
      assert.deepEqual(state.shots.at(-1),{...cell,seat:winner,outcome:i===ship.length-1?'sunk':'hit'});
      assert.equal(state.revision,before.revision+1);
      checkView(state,fleets[winner]);
      if(state.shots.length===2) await assert.rejects(write('shoot',state,cell),fail('ALREADY_SHOT'));
      if(state.shots.length<21) assert.equal(state.turn,winner);
      else assert.deepEqual(await write('shoot',before,{...cell,request}),{...state,replayed:true});
    }
  }
  assert.equal(state.status,'finished');
  assert.equal(state.winner,winner);
  await assert.rejects(write('shoot',state,{x:9,y:9}),fail('ROUND_CLOSED'));
  assert.deepEqual(await rpc('stats'),{wins:1,losses:0,abandoned:0});
  await login(seats[loser]);
  checkView(await snapshot(state.id),fleets[loser]);
  assert.deepEqual(await rpc('stats'),{wins:0,losses:1,abandoned:0});
  const rematch=await write('rematch',state);
  assert.notEqual(rematch.id,state.id);
  assert.notEqual(rematch.stream,state.stream);
  assert.equal(rematch.status,'waiting');
  assert.equal(rematch.seat,1);
  assert.deepEqual(rematch.shots,[]);
  checkView(rematch,[]);
  await login(seats[winner]);
  assert.equal((await write('decline',rematch)).status,'cancelled');
  console.log('PASS Battleship turns, miss, hit, sunk, request replay, 20-deck win, hidden survivor and fresh rematch');

  const resigned=await startRound();
  await login(b);
  assert.equal((await inbox()).filter(i=>i.kind==='game_invite').length,1,'muted invitations do not add a notice');
  await login(a);
  const end=await write('resign',resigned);
  assert.equal(end.winner,2);
  checkView(end,fleets[1]);
  const late=await startRound();
  await db.exec('reset role');
  await db.query("update private_community.battleship_rooms set expires_at=now()-interval '1 second' where id=$1",[late.id]);
  await login(seats[late.turn]);
  const abandoned=await write('shoot',late,{x:0,y:0});
  assert.equal(abandoned.status,'abandoned');
  assert.equal(abandoned.winner,null);
  assert.deepEqual(abandoned.shots,[]);
  assert.equal((await snapshot(late.id)).status,'abandoned');
  assert.equal((await rpc('stats')).abandoned,1);
  const blocked=await startRound();
  await one("select public.friend_blocks('block',$1)",[b]);
  await assert.rejects(snapshot(blocked.id),hidden);
  await login(b);
  await assert.rejects(snapshot(blocked.id),hidden);
  await assert.rejects(write('resign',blocked),hidden);
  await login(a);
  await one("select public.friend_blocks('unblock',$1)",[b]);
  const stopped=await snapshot(blocked.id);
  assert.equal(stopped.status,'abandoned');
  assert.notEqual(stopped.stream,blocked.stream);
  const record=await rpc('stats');
  assert.equal(record.abandoned,2);
  assert.equal(record.wins+record.losses,2);
  await one("select public.friends_mvp('remove',target=>$1)",[b]);
  await assert.rejects(snapshot(blocked.id),hidden);
  assert.deepEqual(await rpc('stats'),record);
  console.log('PASS Battleship surrender, timeout, blocks and retained personal results after friend removal');

  await login(c);
  const draft=await write('bot');
  const resume={request:randomUUID()};
  assert.equal((await rpc('bot',resume)).id,draft.id);
  const cancelled=await write('cancel',draft);
  assert.equal(cancelled.status,'cancelled');
  assert.deepEqual(await rpc('bot',resume),{...cancelled,replayed:true},
    'a delayed retry of resume must not create another round');
  assert.deepEqual(await rpc('stats'),{wins:0,losses:0,abandoned:0});
  const bot=await write('bot');
  assert.deepEqual([bot.status,bot.seat,bot.peer,bot.username],['placing',1,null,'Bot']);
  assert.deepEqual(bot.ready,[false,true]);
  checkView(bot,[]);
  const fleet=await rpc('auto',{room:bot.id});
  let solo=await write('ready',bot,{fleet});
  checkView(solo,fleet);
  for(let cell=0;cell<100 && solo.status==='playing';cell++){
    assert.equal(solo.turn,1);
    const x=cell%10,y=Math.floor(cell/10);
    solo=await write('shoot',solo,{x,y});
    checkView(solo,fleet);
  }
  assert.equal(solo.status,'finished');
  assert.ok([1,2].includes(solo.winner));
  const botShots=solo.shots.filter(s=>s.seat===2);
  assert.equal(new Set(botShots.map(s=>s.x+10*s.y)).size,botShots.length);
  assert.equal(solo.shots.filter(s=>s.seat===solo.winner && s.outcome!=='miss').length,20);
  const stats=await rpc('stats');
  assert.deepEqual(stats,{wins:Number(solo.winner===1),losses:Number(solo.winner===2),abandoned:0});
  await db.exec('reset role');
  await db.query("update auth.users set banned_until=now()+interval '1 hour' where id=$1",[c]);
  await login(c);
  await assert.rejects(snapshot(bot.id),fail('PROFILE_REQUIRED'));
  console.log('PASS Battleship private server bot, no repeated targets, completed game and suspended-account denial');
} catch(e) {
  console.error(e.code,e.message.slice(0,500),e.stack?.match(/battleship-db.mjs:\d+/)?.[0]);
  process.exitCode=1;
} finally {await db.close();}
