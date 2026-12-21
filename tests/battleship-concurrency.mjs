// node tests/battleship-concurrency.mjs /absolute/postgres/bin /absolute/node_modules/pg
// Real overlapping transactions on a disposable loopback server.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {withLocalPostgres} from './fixtures/local-postgres.mjs';
import {migrations} from './fixtures/friends-migrations.mjs';

const users=[null,randomUUID(),randomUUID()];
const fleet=[[0,0,4],[5,0,3],[0,2,3],[4,2,2],[7,2,2],[0,4,2],[3,4,1],[5,4,1],[7,4,1],[9,4,1]]
  .map(([x,y,length])=>({x,y,length,axis:'H'}));
const cells=fleet.flatMap(({x,y,length})=>Array.from({length},(_,i)=>({x:x+i,y})));
const value=async(client,sql,args=[])=>Object.values((await client.query(sql,args)).rows[0])[0];
const call=(action,state=null,{peer=null,ships=null,x=null,y=null,request=randomUUID()}={})=>client=>
  value(client,'select public.battleship($1,$2,$3,$4,$5,$6,$7,$8)',
    [action,state?.id,peer,request,state?.revision,ships && JSON.stringify(ships),x,y]);
async function begin(client,seat) {
  await client.query('begin isolation level read committed');
  await value(client,"select set_config('test.uid',$1,true)",[users[seat]]);
  await client.query("set local role authenticated; set local statement_timeout='10s'");
}

await withLocalPostgres(process.argv[2],process.argv[3],async(observer,a,b)=>{
  for(const file of ['tests/fixtures/friends-auth.sql','preview/schema.sql','tests/fixtures/friends-schema.sql',
    ...[...migrations,'20261220010000_battleship.sql'].map(name=>'supabase/migrations/'+name)]){
    await observer.query(await readFile(new URL('../'+file,import.meta.url),'utf8'));
  }
  for(const seat of [1,2]){
    await observer.query('insert into auth.users(id,email_confirmed_at) values($1,now())',[users[seat]]);
    await observer.query("insert into public.community_profiles(user_id,username,display_name,avatar) values($1,$2,$2,'🐾')",
      [users[seat],seat===1?'alice':'bobby']);
  }

  async function once(seat,operation) {
    await begin(a,seat);
    try {
      const result=await operation(a);
      await a.query('commit');
      return result;
    } catch(error) {
      await a.query('rollback');
      throw error;
    }
  }

  // A sequential execution cannot pass. PostgreSQL must report the actual
  // blocking session before the first writer releases its transaction.
  async function race(firstSeat,secondSeat,first,second) {
    await begin(a,firstSeat);
    await begin(b,secondSeat);
    const left=await first(a);
    let done=false;
    const pending=second(b).then(result=>({result}),error=>({error})).finally(()=>{done=true;});
    let blocked=false;
    const deadline=performance.now()+5000;
    while(!done && !blocked && performance.now()<deadline){
      blocked=await value(observer,'select $1=any(pg_blocking_pids($2))',[a.processID,b.processID]);
    }
    await a.query('commit');
    const {result,error}=await pending;
    await b.query(error?'rollback':'commit');
    assert.equal(blocked,true,'second action must wait for the first writer');
    if(error && error.code!=='P0001') throw error;
    return [left,error?error.message:result];
  }

  const request=await once(1,c=>value(c,"select public.friends_mvp('send','bobby')"));
  await once(2,c=>value(c,"select public.friends_mvp('respond',target=>$1,decision=>'accept')",[request.id]));
  const create=call('create',null,{peer:users[2]});
  const [invitation,duplicate]=await race(1,2,create,call('create',null,{peer:users[1]}));
  assert.equal(duplicate,'INVITE_PENDING');
  const accept=call('accept',invitation);
  const [placing,retry]=await race(2,2,accept,accept);
  assert.equal(placing.status,'placing');
  assert.deepEqual(retry,{...placing,replayed:true});
  const [firstReady,playing]=await race(1,2,call('ready',placing,{ships:fleet}),call('ready',placing,{ships:fleet}));
  assert.deepEqual(firstReady.ready,[true,false]);
  assert.deepEqual(playing.ready,[true,true]);
  assert.equal(playing.status,'playing');
  assert.equal(playing.revision,placing.revision+2);
  console.log('PASS overlapping invitations, duplicate acceptance, simultaneous readiness');

  const seat=playing.turn;
  const [hit,stale]=await race(seat,seat,call('shoot',playing,cells[0]),call('shoot',playing,{x:9,y:9}));
  assert.equal(stale,'STALE_REVISION');
  assert.equal(hit.shots.length,1);
  assert.equal(hit.turn,seat);
  const second=call('shoot',hit,cells[1]);
  const [again,replay]=await race(seat,seat,second,second);
  assert.deepEqual(replay,{...again,replayed:true});
  assert.equal(again.shots.length,2);
  let state=again;
  for(const cell of cells.slice(2,-1)) state=await once(seat,call('shoot',state,cell));
  const [win,closed]=await race(seat,3-seat,call('shoot',state,cells.at(-1)),call('resign',state));
  assert.equal(closed,'ROUND_CLOSED');
  assert.equal(win.winner,seat);
  assert.equal(win.shots.length,20);
  assert.deepEqual(await once(seat,call('stats')),{wins:1,losses:0,abandoned:0});
  assert.deepEqual(await once(3-seat,call('stats')),{wins:0,losses:1,abandoned:0});
  console.log('PASS overlapping moves, replay, final deck vs surrender, one result per player');

  const invited=await once(1,call('rematch',win));
  const next=await once(2,call('accept',invited));
  const [,active]=await race(1,2,call('ready',next,{ships:fleet}),call('ready',next,{ships:fleet}));
  const shooter=active.turn;
  const [block,denied]=await race(3-shooter,shooter,
    c=>value(c,"select public.friend_blocks('block',$1)",[users[shooter]]),call('shoot',active,cells[0]));
  assert.equal(block.status,'blocked');
  assert.equal(denied,'NOT_FOUND');
  assert.equal(await value(observer,'select count(*)::int from private_community.battleship_shots where room=$1',[active.id]),0);
  assert.equal((await once(shooter,call('stats'))).abandoned,1);
  console.log('PASS block vs shot revokes access before a shot can land');
});
