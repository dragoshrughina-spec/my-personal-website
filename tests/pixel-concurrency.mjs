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

  // Different coordinates must still share one strictly ordered event cursor.
  for (const n of [7,8]) {
    await observer.query('insert into auth.users(id,email_confirmed_at) values($1,now())',[id(n)]);
    await observer.query("insert into public.community_profiles(user_id,username,display_name,avatar) values($1,$2,$2,'🐾')",
      [id(n),'pixeltest'+n]);
  }
  const [seven,eight]=await overlap(7,8,db=>place(db,event,7,12,12,7),db=>place(db,event,8,13,13,8));
  assert.deepEqual([seven.revision,eight.revision],[7,8]);
  assert.deepEqual((await board(observer,event,6)).cells,[[12,12,7],[13,13,8]]);
  console.log('PASS concurrent different cells, two revisions and both deltas');

  // Two real backend connections race for the same queue.
  const take = db=>scalar(db,'select public.pixel_claim_delivery()');
  await a.query("begin; set local role service_role");
  const first=await take(a);
  assert.deepEqual(first.items.map(i=>i.body.revision),[1,2,3,4,5,6,7,8]);
  await b.query("begin; set local role service_role; set local statement_timeout='10s'");
  const other=take(b);
  const until=performance.now()+5000;
  let waiting=false;
  while(!waiting && performance.now()<until){
    waiting=await scalar(observer,'select $1=any(pg_blocking_pids($2))',[a.processID,b.processID]);
  }
  await a.query('commit');
  assert.deepEqual((await other).items,[]);
  await b.query('commit');
  assert.ok(waiting);
  const receipt=await scalar(observer,'select public.pixel_finish_delivery($1,$2::uuid[])',
    [first.lease,first.items.map(i=>i.id)]);
  assert.equal(receipt.acked,8);
  assert.deepEqual(receipt.next.items,[]);
  console.log('PASS overlapping workers, one ordered batch, no second lease');
  // Use the real clock: no timestamp manipulation for the next legal move.
  const limit=await scalar(observer,"select public.admin_pixel_cooldown('test-owner',$1)",
    [JSON.stringify({eventId:event,cooldown:1,confirm:true})]);
  assert.equal(limit.revision,9);
  await begin(a,7);
  await a.query('select pg_sleep(1.02)');
  assert.equal((await place(a,event,9,12,12,10)).revision,10);
  await a.query('commit');
  assert.equal((await stats(observer,event)).total,9);
  console.log('PASS legal move after real cooldown expiry');
});
