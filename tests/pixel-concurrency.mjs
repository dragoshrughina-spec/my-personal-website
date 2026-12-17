// node tests/pixel-concurrency.mjs <absolute-postgres-bin> <absolute-node_modules/pg>
import assert from 'node:assert/strict';
import { withLocalPostgres } from './fixtures/local-postgres.mjs';
import { board, id, place, scalar, setupPixel, stats } from './fixtures/pixel.mjs';

async function begin(db,player) {
  await db.query("begin isolation level read committed; set local statement_timeout='10s'");
  await scalar(db,"select set_config('test.uid',$1,true)",[id(player)]);
  await db.query('set local role authenticated');
}

await withLocalPostgres(process.argv[2],process.argv[3],async (observer,a,b) => {
  assert.equal(new Set([observer.processID,a.processID,b.processID]).size,3);
  await setupPixel(observer);
  const event = (await board(observer)).eventId;
  console.log('PostgreSQL',await scalar(observer,'show server_version'),'READ COMMITTED, two writers + observer');

  // A remains uncommitted until the server confirms B is waiting for A.
  async function overlap(left,right,first,second,rollback=false) {
    const cursor = (await board(observer,event)).revision;
    await begin(a,left);
    await begin(b,right);
    const initial = await first(a);
    let done=false, blocked=false;
    const pending = second(b).then(value=>({value}),error=>({error})).finally(()=>{done=true});
    const deadline=performance.now()+5000;
    while (!done && !blocked && performance.now()<deadline) {
      blocked = await scalar(observer,'select $1=any(pg_blocking_pids($2))',[a.processID,b.processID]);
    }
    const snapshot = await board(observer,event,cursor);
    const queued = await scalar(observer,'select count(*)::int from private_community.pixel_outbox');
    assert.equal(queued,cursor,'Uncommitted delivery visible');
    await a.query(rollback ? 'rollback' : 'commit');
    const {value,error} = await pending;
    await b.query(error ? 'rollback' : 'commit');
    assert.ok(blocked,'No concurrent lock wait observed');
    assert.equal(snapshot.revision,cursor);
    assert.deepEqual(snapshot.cells,[]);
    if (error && error.code!=='P0001') throw error;
    return [initial, error ? error.message : value];
  }

  const paint = (request,color) => db => place(db,event,request,3,4,color);
  const [one,two] = await overlap(1,2,paint(1,1),paint(1,2));
  assert.equal(one.revision,1);
  assert.equal(two.revision,2);
  assert.deepEqual((await board(observer,event,0)).cells,[[3,4,2]]);
  const pair = await stats(observer,event);
  assert.deepEqual([pair.total,pair.players],[2,2]);
  console.log('PASS same coordinate, two players, committed order and coalesced deltas');

  const [third,denied] = await overlap(3,3,paint(2,3),paint(3,4));
  assert.equal(third.revision,3);
  assert.equal(denied,'COOLDOWN');
  const [fourth,retried] = await overlap(4,4,paint(4,5),paint(4,5));
  assert.equal(fourth.revision,4);
  assert.deepEqual(retried,{...fourth,replayed:true});
  const [fifth,conflict] = await overlap(5,5,paint(5,6),paint(5,7));
  assert.equal(fifth.revision,5);
  assert.equal(conflict,'REQUEST_CONFLICT');
  console.log('PASS same-account cooldown, simultaneous replay and mismatched request ID');

  const [,retry] = await overlap(6,6,paint(6,8),paint(6,8),true);
  assert.equal(retry.revision,6);
  assert.equal(retry.replayed,false);
  const snapshot = await board(observer,event,2);
  assert.deepEqual(snapshot.cells,[[3,4,8]]);
  const final = await stats(observer,event,10);
  assert.deepEqual([final.total,final.players],[6,6]);
  assert.ok(final.leaders.every(row=>row.score===1));
  assert.equal(await scalar(observer,'select count(*)::int from private_community.pixel_moves where event_id=$1',[event]),6);
  assert.equal(await scalar(observer,'select count(*)::int from private_community.pixel_outbox'),6);
  console.log('PASS rollback then retry, no lost revisions or duplicate scores');
});
