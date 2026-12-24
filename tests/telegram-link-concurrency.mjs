// Real multi-connection PostgreSQL. Requires explicit local server-bin path and
// pg package. Existing helper always initializes a disposable loopback cluster.
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {setTimeout as delay} from 'node:timers/promises';
import {withLocalPostgres} from './fixtures/local-postgres.mjs';
const ids=[1,2,3,4].map(i=>'00000000-0000-4000-8000-00000000000'+i);
const value=async(db,q,args=[]) => (await db.query(q,args)).rows[0].value;
const rpc=(db,op,args)=>value(db,'select public.telegram_link_'+op+'('+args.map((_,i)=>'$'+(i+1)).join(',')+') as value',args);
await withLocalPostgres(process.argv[2],process.argv[3],async(observer,a,b)=>{
  assert.equal(new Set([observer.processID,a.processID,b.processID]).size,3);
  for(const f of ['fixtures/friends-auth.sql','../preview/schema.sql','fixtures/friends-schema.sql',
    '../supabase/migrations/20261204000000_stage3_admin_roles_support.sql',
    '../supabase/migrations/20261224133649_telegram_link_mvp.sql']){
    await observer.query(await readFile(new URL(f,import.meta.url),'utf8'));
  }
  for(const id of ids)await observer.query('insert into auth.users(id,email_confirmed_at) values($1,now())',[id]);
  async function begin(c){await c.query("begin isolation level read committed; set local role service_role; set local statement_timeout='10s'")}
  async function as(c,action){await begin(c);try{const x=await action(c);await c.query('commit');return x}catch(e){await c.query('rollback');throw e}}
  const one=(name,args)=>as(a,db=>rpc(db,name,args));
  const make=()=>({attempt:randomUUID(),digest:randomBytes(32).toString('hex'),nonce:randomBytes(32).toString('base64url'),verifier:randomBytes(32).toString('base64url')});
  async function start(id){
    const r=make();await one('start',[id,r.attempt,r.digest,r.nonce,r.verifier,false,false]);return r;
  }
  const claim=(db,id,r)=>rpc(db,'claim',[id,r.digest]);
  const complete=(db,id,r,sub,tgId)=>rpc(db,'complete',[id,r.attempt,sub,tgId,null,null]);
  const status=async id=>(await one('status',[id])).link;

  // Prove a real overlapping wait, not two sequential requests. No connection
  // strings, existing cluster, network users or real records are involved.
  async function overlap(left,right,expectedError){
    await begin(a);await begin(b);let pending;
    try{
      await left(a);
      let finished=false;
      pending=right(b).then(data=>({data}),error=>({error:error.message})).finally(()=>{finished=true});
      let waiting=false;
      for(let i=0;i<100&&!finished&&!waiting;i++){
        waiting=await value(observer,'select $1::int=any(pg_blocking_pids($2::int)) as value',[a.processID,b.processID]);
        if(!waiting)await delay(25);
      }
      assert.equal(waiting,true,'Two independent PostgreSQL transactions must overlap');
      await a.query('commit');
      const outcome=await pending;
      assert.equal(outcome.error,expectedError);
      await b.query(expectedError?'rollback':'commit');
    }catch(e){
      await a.query('rollback');if(pending)await pending;await b.query('rollback');throw e;
    }
  }
  const [A,B,C,D]=ids;
  let ar=await start(A),br=await start(B);
  await one('claim',[A,ar.digest]);await one('claim',[B,br.digest]);
  await overlap(db=>complete(db,A,ar,'same-subject','101'),db=>complete(db,B,br,'same-subject','102'),'TELEGRAM_UNAVAILABLE');
  assert.equal((await status(A)).telegramId,'101');assert.equal(await status(B),null);
  await one('abort',[B,br.attempt]);
  console.log('PASS two concurrent distinct-account writes: unique OIDC subject');

  let cr=await start(C),dr=await start(D);
  await one('claim',[C,cr.digest]);await one('claim',[D,dr.digest]);
  await overlap(db=>complete(db,C,cr,'numeric-first','103'),db=>complete(db,D,dr,'numeric-second','103'),'TELEGRAM_UNAVAILABLE');
  assert.equal((await status(C)).telegramId,'103');assert.equal(await status(D),null);
  console.log('PASS concurrent distinct OIDC subjects: same numeric Telegram identity');

  br=await start(B);
  await overlap(db=>claim(db,B,br),db=>claim(db,B,br),'STATE_EXPIRED');
  console.log('PASS concurrent callback claims: exactly one can use state');
  await overlap(db=>rpc(db,'unlink',[B]),db=>complete(db,B,br,'late-after-unlink','104'),'STATE_EXPIRED');
  assert.equal(await status(B),null);
  console.log('PASS concurrent unlink and late callback: unlink wins, no link resurrection');
});
