// Real PostgreSQL semantics in disposable PGlite. The private HTTP boundary is a stub.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {setupPixel, id, scalar, board, place} from './fixtures/pixel.mjs';
import {drainPixel} from '../supabase/functions/site-posts/pixel-relay.ts';
const {PGlite}=await import(pathToFileURL(process.argv[2]).href);
const db=new PGlite();
const sql=(s,a=[])=>scalar(db,s,a);
const claim=()=>sql('select public.pixel_claim_delivery()');
const finish=b=>sql('select public.pixel_finish_delivery($1,$2::uuid[])',[b.lease,b.items.map(x=>x.id)]);
const tick=()=>sql('select pixel_preview_http.recover_due()');
const expire=()=>sql("update private_community.pixel_outbox set available_at=now()-interval '1 second' where lease is not null returning true");
const failmode=mode=>sql("select set_config('test.http',$1,false)",[mode]);
const due=()=>db.exec("update pixel_preview_http.recovery_state set retry_at=now()-interval '1 second' where singleton");
const calls=()=>sql("select last_value::int from tick_calls");
const move=async(n,x=n)=>{
  await sql("select set_config('test.uid',$1,false)",[id(n)]);
  return place(db,(await board(db)).eventId,100+n,x,1,n);
};
try {
  await setupPixel(db);
  await db.exec(`
    create role authenticator;
    create schema pixel_preview_http;
    create sequence tick_calls;
    create function pixel_preview_http.run_drain() returns jsonb language plpgsql as $$
    begin
      perform nextval('public.tick_calls');
      if current_setting('test.http',true)='bad' then raise exception 'private upstream detail'; end if;
      return '{"status":200,"claimed":1,"acked":1}';
    end $$;`);
  await db.exec(await readFile('preview/pixel-recovery.sql','utf8'));
  assert.equal((await tick()).state,'idle');
  assert.equal(await sql("select is_called from tick_calls"),false);
  for(const role of ['anon','authenticated','service_role','authenticator']) {
    await db.exec('set role '+role);
    await assert.rejects(tick(),{code:'42501'});
    await assert.rejects(sql('select private_community.pixel_delivery_due()'),{code:'42501'});
    if(role!=='service_role') await assert.rejects(finish({lease:id(9),items:[]}),{code:'42501'});
    await db.exec('reset role');
  }
  await move(1);
  const sent=[];
  const rpc=async(name,args)=>{
    if(name==='pixel_claim_delivery')return {data:await claim()};
    if(name==='pixel_finish_delivery')return {data:await sql('select public.pixel_finish_delivery($1,$2::uuid[])',[args.p_lease,args.p_ids])};
    assert.equal(name,'pixel_ack_delivery');
    return {data:await sql('select public.pixel_ack_delivery($1,$2::uuid[])',[args.p_lease,args.p_ids])};
  };
  // Another committed move arrives during each publish. Only one follow-up is allowed.
  const r=await drainPixel({key:'local.test:'+crypto.randomUUID(),prefix:'isolated'},rpc,async(_,opts)=>{
    sent.push(JSON.parse(JSON.parse(opts.body)[0].data).revision);
    await move(sent.length+1);
    assert.equal((await claim()).items.length,0);
    return new Response(null,{status:201});
  });
  assert.deepEqual(sent,[1,2]);
  assert.deepEqual(r,{claimed:2,acked:2});
  const third=await claim();
  assert.deepEqual(third.items.map(x=>x.body.revision),[3]);
  assert.equal((await finish(third)).acked,1);
  console.log('PASS idle, ACL, ordering during publish, bounded handoff to actual TS relay');
  await move(4);
  let first;
  for(const seconds of [20,40,80,160,300]){
    const batch=await claim();
    first??=batch;
    assert.deepEqual(batch.items,first.items);
    const left=await sql('select round(extract(epoch from available_at-clock_timestamp()))::int from private_community.pixel_outbox where revision=4');
    assert.ok(Math.abs(left-seconds)<=1);
    assert.equal((await tick()).state,'idle');
    await expire();
    assert.equal((await finish(batch)).acked,0);
  }
  assert.equal((await tick()).state,'idle');
  assert.equal(await sql('select attempts from private_community.pixel_outbox where parked_at is not null'),5);
  assert.equal((await claim()).items.length,0);
  assert.equal(await sql('select is_called from tick_calls'),false);
  console.log('PASS stable ID, all backoff steps, stale ACK refused, retained after 5 leases');
  await move(5);
  await failmode('bad');
  assert.deepEqual(await tick(),{state:'failed',failures:1});
  assert.equal((await tick()).state,'backoff');
  assert.equal(await calls(),1);
  await due();await failmode('ok');
  assert.equal((await tick()).state,'complete');
  assert.equal(await sql('select failures from pixel_preview_http.recovery_state'),0);
  await failmode('bad');
  for(let attempt=1;attempt<=5;attempt++){
    await due();
    assert.deepEqual(await tick(),{state:'failed',failures:attempt});
  }
  await due();
  assert.equal((await tick()).state,'suspended');
  assert.equal(await calls(),7);
  const healthy=await claim();
  assert.deepEqual(healthy.items.map(i=>i.body.revision),[5]);
  assert.equal((await finish(healthy)).acked,1);
  assert.equal((await board(db)).revision,5);
  assert.equal(await sql('select count(*)::int from private_community.pixel_moves'),5);
  console.log('PASS pre-lease circuit breaker, no HTTP storm, reset on success, gameplay preserved');
} finally { await db.close() }
