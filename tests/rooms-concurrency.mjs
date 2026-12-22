// node tests/rooms-concurrency.mjs /absolute/postgres/bin /absolute/node_modules/pg
// Overlap is required: verify the blocking PID before releasing the first writer.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {withLocalPostgres} from './fixtures/local-postgres.mjs';
import {install,alice,bobby,carol,david,value,room} from './fixtures/rooms.mjs';

const unavailable={error:'CODE_UNAVAILABLE'};
const block=peer=>db=>value(db,"select public.friend_blocks('block',$1)",[peer]);
const join=r=>room('join',r.game,{code:r.code});
const get=r=>room('get',r.game,{id:r.roomId});
const cancel=r=>room('cancel',r.game,{id:r.roomId});

await withLocalPostgres(process.argv[2],process.argv[3],async(observer,a,b)=>{
  await install(observer);
  async function begin(db,user) {
    await db.query('begin isolation level read committed');
    await value(db,"select set_config('test.uid',$1,true)",[user]);
    await db.query("set local role authenticated; set local statement_timeout='10s'");
  }
  async function once(user,action) {
    await begin(a,user);
    try {
      const result=await action(a);
      await a.query('commit');
      return result;
    } catch(error) {
      await a.query('rollback');
      throw error;
    }
  }
  async function race(user1,first,user2,second) {
    await begin(a,user1);
    await begin(b,user2);
    const left=await first(a);
    let done=false;
    const right=second(b).then(result=>({result}),error=>({error})).finally(()=>{done=true;});
    let blocked=false;
    const deadline=performance.now()+5000;
    while(!done && !blocked && performance.now()<deadline) {
      blocked=await value(observer,'select $1=any(pg_blocking_pids($2))',[a.processID,b.processID]);
      if(!blocked) await delay(10);
    }
    await a.query('commit');
    const {result,error}=await right;
    await b.query(error?'rollback':'commit');
    assert.ok(blocked,'second session did not wait for the first');
    if(error && error.code!=='P0001') throw error;
    return [left,error?error.message:result];
  }

  for(const game of ['xo','battleship']) {
    const create=room('create',game);
    const [ticket,again]=await race(alice,create,alice,create);
    assert.equal(again.replayed,true);
    assert.equal(again.roomId,ticket.roomId);
    const enter=join(ticket);
    const [winner,loser]=await race(bobby,enter,carol,join(ticket));
    assert.equal(winner.roomId,ticket.roomId);
    assert.equal(winner.seat,2);
    assert.deepEqual(loser,unavailable);
    assert.equal((await once(alice,get(ticket))).peer,bobby);
    assert.deepEqual(await once(bobby,enter),{...winner,replayed:true});
    await assert.rejects(once(carol,get(ticket)),/NOT_FOUND/);
    const table=game==='xo'?'friend_rooms':'battleship_rooms';
    assert.equal(await value(observer,'select count(*)::int from private_community.'+table+' where admission=$1',
      [ticket.roomId]),1);
    assert.equal(await value(observer,'select count(*)::int from private_community.friend_links'),0);
    console.log('PASS',game,'simultaneous duplicate create and two distinct joiners, one seat and one game');
  }

  const pending=await once(alice,room('create'));
  const enter=join(pending);
  const [accepted,retry]=await race(carol,enter,carol,enter);
  assert.deepEqual(retry,{...accepted,replayed:true});
  const move=db=>value(db,'select public.play_friend_move($1,0,0)',[accepted.inviteId]);
  const [,denied]=await race(carol,block(alice),alice,move);
  assert.equal(denied,'NOT_FOUND');
  await once(carol,db=>value(db,"select public.friend_blocks('unblock',$1)",[alice]));
  assert.equal((await once(alice,get(pending))).status,'expired');
  await assert.rejects(once(alice,move),/EXPIRED/);
  console.log('PASS duplicate join and block vs X/O move, no revival after unblock');

  const other=await once(alice,room('create','battleship'));
  const [,blocked]=await race(alice,block(david),david,join(other));
  assert.deepEqual(blocked,unavailable);
  const [,cancelled]=await race(alice,cancel(other),carol,join(other));
  assert.deepEqual(cancelled,unavailable);
  const last=await once(alice,room('create','xo'));
  const [,closed]=await race(bobby,join(last),alice,cancel(last));
  assert.equal(closed,'ROUND_CLOSED');
  assert.equal((await once(alice,get(last))).status,'playing');
  console.log('PASS block vs join without friendship and both cancel/join orders');

  const request=await once(bobby,db=>value(db,"select public.friends_mvp('send','carol')"));
  await once(carol,db=>value(db,"select public.friends_mvp('respond',target=>$1,decision=>'accept')",[request.id]));
  for(const game of ['xo','battleship']) {
    const r=await once(bobby,room('invite',game,{peer:carol}));
    const accept=room('accept',game,{id:r.roomId});
    const [first,replay]=await race(carol,accept,carol,accept);
    assert.deepEqual(replay,{...first,replayed:true});
    assert.equal(first.roomId,r.roomId);
  }
  console.log('PASS concurrent duplicate friend acceptance in both engines');

  for(let i=0;i<8;i++) assert.deepEqual(await once(david,room('join','xo',{code:'bad'})),unavailable);
  const bad=()=>room('join','battleship',{code:'bad'});
  const [tenth,eleventh]=await race(david,bad(),david,bad());
  assert.deepEqual(tenth,unavailable);
  assert.deepEqual(eleventh,{error:'RATE_LIMITED'});
  console.log('PASS overlapping guesses cannot cross the shared attempt limit');

  // The first session represents a fixture administrator. The second sees
  // the old committed state and must wait on the reservation before admitting.
  const expiring=await once(carol,room('create'));
  const [,late]=await race(carol,async db=>{
    await db.query('reset role');
    await db.query("update private_community.room_codes set expires_at=clock_timestamp()-interval '1 second' where id=$1",
      [expiring.roomId]);
  },bobby,join(expiring));
  assert.deepEqual(late,unavailable);
  assert.equal((await once(carol,get(expiring))).status,'expired');
  console.log('PASS expiry rechecked after waiting for the room lock');

  const gate=await once(carol,room('create','battleship'));
  const [,revoked]=await race(carol,async db=>{
    await db.query('reset role');
    await db.query('select id from private_community.room_codes where id=$1 for update',[gate.roomId]);
    await db.query('update auth.users set email_confirmed_at=null where id=$1',[bobby]);
  },bobby,join(gate));
  assert.equal(revoked,'PROFILE_REQUIRED');
  assert.equal((await once(carol,get(gate))).status,'waiting');
  assert.equal(await value(observer,'select count(*)::int from private_community.battleship_rooms where admission=$1',
    [gate.roomId]),0);
  console.log('PASS revoked guest verification during lock wait leaves seat and game untouched');
});
