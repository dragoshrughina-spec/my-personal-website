// node tests/friends-concurrency.mjs <absolute-postgres-bin> <absolute-node_modules/pg>
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { withLocalPostgres } from './fixtures/local-postgres.mjs';
import { migrations } from './fixtures/friends-migrations.mjs';

const uid = n => '00000000-0000-4000-8000-' + String(n).padStart(12,'0');
const username = n => 'qauser' + n;
const value = async (c,sql,args=[]) => Object.values((await c.query(sql,args)).rows[0])[0];
const rpc = (c,op,handle=null,target=null,decision=null,game=null) =>
  value(c,'select public.friends_mvp($1,$2,$3,$4,$5)',[op,handle,target,decision,game]);
const send = n => c => rpc(c,'send',username(n));

async function begin(c,n) {
  await c.query('begin isolation level read committed');
  await value(c,"select set_config('test.uid',$1,true)",[uid(n)]);
  await c.query("set local role authenticated; set local statement_timeout='10s'");
}

async function as(c,n,action) {
  await begin(c,n);
  try {
    const result = await action(c);
    await c.query('commit');
    return result;
  } catch (error) {
    await c.query('rollback');
    throw error;
  }
}

await withLocalPostgres(process.argv[2],process.argv[3],async (observer,a,b) => {
  const scalar = (...args) => value(observer,...args);
  const load = async file => observer.query(await readFile(new URL(file,import.meta.url),'utf8'));
  const migrate = file => load('../supabase/migrations/' + file);
  assert.equal(new Set([observer.processID,a.processID,b.processID]).size,3);
  console.log('PostgreSQL',await scalar('show server_version'),'READ COMMITTED, two writers + observer');
  for (const file of ['fixtures/friends-auth.sql','../preview/schema.sql','fixtures/friends-schema.sql']) {
    await load(file);
  }
  for (let n=1; n<=80; n++) {
    await observer.query('insert into auth.users(id,email_confirmed_at) values($1,now())',[uid(n)]);
    await observer.query("insert into public.community_profiles(user_id,username,display_name,avatar) values($1,$2,$2,'🐾')",
      [uid(n),username(n)]);
  }
  const fix = migrations.indexOf('20261215000000_friends_sender_quota.sql');
  assert.ok(fix > 0);
  for (const file of migrations.slice(0,fix)) await migrate(file);
  for (let n=2; n<=20; n++) await as(a,1,send(n));
  const count = () => scalar('select count(*)::int from private_community.friend_links where sender=$1 and accepted_at is null',[uid(1)]);
  assert.equal(await count(),19);
  for (const file of migrations.slice(fix)) await migrate(file);
  assert.equal(await count(),19);
  assert.equal(await scalar('select count(*)::int from public.community_profiles'),80);

  // Do not commit A until B has finished or PostgreSQL itself confirms B waits for A.
  // A sequential schedule must not accidentally pass as a concurrency test.
  async function overlap(left,right,first,second) {
    await begin(a,left);
    await begin(b,right);
    const x = await first(a);
    let done=false, blocked=false;
    const pending = second(b).then(result=>({result}),error=>({error})).finally(()=>{done=true});
    const deadline=performance.now()+5000;
    while (!done && !blocked && performance.now()<deadline) {
      blocked = await scalar('select $1=any(pg_blocking_pids($2))',[a.processID,b.processID]);
    }
    await a.query('commit');
    const {result,error} = await pending;
    await b.query(error ? 'rollback' : 'commit');
    if (error && error.code!=='P0001') throw error;
    return [x.status ?? x.revision, error ? error.message : result.status ?? result.revision, blocked];
  }

  const quota = await overlap(1,1,send(21),send(22));
  assert.equal(await count(),20);
  assert.deepEqual(quota,['pending','RATE_LIMITED',true]);
  assert.equal(await scalar('select count(distinct recipient)::int from private_community.friend_links where sender=$1',[uid(1)]),20);
  const events = await observer.query(`
    select n.recipient from private_community.friend_notifications n
    where n.actor=$1 and n.kind='friend_request' order by n.recipient`,[uid(1)]);
  assert.deepEqual(events.rows.map(r=>r.recipient),Array.from({length:20},(_,i)=>uid(i+2)));
  assert.equal(await scalar('select count(*)::int from private_community.friend_notifications'),20);
  console.log('PASS 19 -> 20, pending / RATE_LIMITED, blocked writer, 20 distinct recipients and notifications');

  assert.deepEqual(await overlap(23,24,send(24),send(23)),['pending','PAIR_EXISTS',true]);
  assert.equal(await scalar('select count(*)::int from private_community.friend_links where sender in ($1,$2)',[uid(23),uid(24)]),1);
  console.log('PASS reciprocal requests: one pair, PAIR_EXISTS');

  const pending = await as(a,25,send(26));
  assert.deepEqual(await overlap(26,25,c=>rpc(c,'respond',null,pending.id,'decline'),send(26)),
    ['declined','PAIR_EXISTS',false]);
  await assert.rejects(as(a,25,send(26)),{code:'P0001',message:'RATE_LIMITED'});
  assert.equal(await scalar('select count(*)::int from private_community.friend_notifications where recipient=$1',[uid(26)]),1);
  console.log('PASS concurrent decline / send, cooldown, no extra notification');

  const request=await as(a,27,send(28));
  await as(b,28,c=>rpc(c,'respond',null,request.id,'accept'));
  const invite=await as(a,27,c=>rpc(c,'invite',null,uid(28),null,'games/tic-tac-toe-online.js'));
  await as(b,28,c=>rpc(c,'answer',null,invite.id,'accept'));
  const move = cell => c=>value(c,'select public.play_friend_move($1,$2,0)',[invite.id,cell]);
  assert.deepEqual(await overlap(27,27,move(0),move(1)),[1,'STALE_REVISION',true]);
  assert.equal(await scalar('select revision from private_community.friend_rooms where invite_id=$1',[invite.id]),1);
  console.log('PASS two moves: revision 1, STALE_REVISION');

  for (let n=30; n<=78; n++) await as(a,n,send(29));
  assert.deepEqual(await overlap(79,80,send(29),send(29)),['pending','pending',true]);
  const inbox=await observer.query('select actor from private_community.friend_notifications where recipient=$1',[uid(29)]);
  assert.equal(inbox.rowCount,50);
  const actors = new Set(inbox.rows.map(row=>row.actor));
  assert.equal(actors.size,50);
  assert.ok(actors.has(uid(79)) && actors.has(uid(80)));
  console.log('PASS inbox: 49 + 2 -> 50 distinct, both new events retained');

  const block = n=>c=>value(c,"select public.friend_blocks('block',$1)",[uid(n)]);
  assert.deepEqual(await overlap(32,33,block(33),send(32)),['blocked','NOT_FOUND',true]);
  assert.equal(await scalar('select count(*)::int from private_community.friend_notifications where actor=$1 and recipient=$2',[uid(33),uid(32)]),0);
  const deferred=await as(a,34,send(35));
  assert.deepEqual(await overlap(34,35,block(35),c=>rpc(c,'respond',null,deferred.id,'accept')),['blocked','NOT_FOUND',true]);
  assert.equal(await scalar('select accepted_at from private_community.friend_links where id=$1',[deferred.id]),null);
  const nextMove=c=>value(c,'select public.play_friend_move($1,2,1)',[invite.id]);
  assert.deepEqual(await overlap(27,28,block(28),nextMove),['blocked','NOT_FOUND',true]);
  assert.equal(await scalar('select revision from private_community.friend_rooms where invite_id=$1',[invite.id]),1);
  console.log('PASS simultaneous block vs new request, accept and move: all three wait and reject after commit');
});
