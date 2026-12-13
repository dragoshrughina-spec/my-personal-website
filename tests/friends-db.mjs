import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
const {PGlite}=await import(pathToFileURL(process.argv[2]));
const db=new PGlite();
const [a,b,c]=[1,2,3].map(i=>'00000000-0000-4000-8000-00000000000'+i);
const game='games/tic-tac-toe-online.js';
const sql = async (s,args=[]) => (await db.query(s,args)).rows[0]?.value;
const as = async id => {
  await db.exec('reset role');
  await sql("select set_config('test.uid',$1,false)",[id]);
  await db.exec('set role authenticated');
};
const rpc=(op,target=null,decision=null,handle=null,g=null)=>
  sql('select public.friends_mvp($1,$2,$3,$4,$5) as value',[op,handle,target,decision,g]);
const send=name=>rpc('send',null,null,name);
const invite=(id,g=game)=>rpc('invite',id,null,null,g);
try {
  await db.exec(`
    create role authenticated; create role anon;
    create schema auth; create schema private_community;
    create function auth.uid() returns uuid language sql as $$
      select current_setting('test.uid',true)::uuid
    $$;
    create table auth.users(id uuid primary key,email_confirmed_at timestamptz,banned_until timestamptz);
    create table private_community.account_admin_state(user_id uuid,blocked_at timestamptz);
    create table public.community_profiles(user_id uuid primary key,username text unique,display_name text,avatar text);
    alter table public.community_profiles enable row level security;
  `);
  for (const [id,name] of [[a,'alice'],[b,'bobby'],[c,'carol']]) {
    await sql('insert into auth.users values ($1,now(),null)',[id]);
    await sql("insert into public.community_profiles values ($1,$2,$2,'fixture')",[id,name]);
  }
  await db.exec(await readFile(new URL('../supabase/migrations/20261213000000_friends_mvp.sql',import.meta.url),'utf8'));
  await db.exec('set role anon');
  await assert.rejects(rpc('friends'),/permission denied/);
  await as(a);
  await assert.rejects(sql('select * from private_community.friend_links'),/permission denied/);
  // Prove default-deny RLS independently of grants in the disposable fixture.
  await db.exec('reset role; grant usage on schema private_community to authenticated; grant select,insert,update,delete on private_community.friend_links,private_community.friend_games to authenticated');
  await as(a);
  await assert.rejects(sql('insert into private_community.friend_links(sender,recipient) values($1,$2)',[a,b]),/row-level security/);
  assert.deepEqual(await rpc('search',null,null,' @BOBBY '),[{userId:b,username:'bobby',displayName:'bobby',avatar:'fixture'}]);
  await assert.rejects(send('alice'),/SELF_REQUEST/);
  await assert.rejects(send('%'),/INVALID_USERNAME/);
  const first=await send('bobby');
  await assert.rejects(send('bobby'),/PAIR_EXISTS/);
  await assert.rejects(rpc('respond',first.id,'accept'),/NOT_FOUND/);
  assert.equal((await rpc('requests'))[0].direction,'outgoing');
  await as(c);
  assert.deepEqual(await rpc('requests'),[]);
  await assert.rejects(rpc('respond',first.id,'accept'),/NOT_FOUND/);
  await as(b);
  await assert.rejects(send('alice'),/PAIR_EXISTS/);
  assert.equal((await rpc('requests'))[0].direction,'incoming');
  assert.equal((await rpc('respond',first.id,'decline')).status,'declined');
  const second=await send('alice');
  await as(a);
  await assert.rejects(rpc('respond',second.id,'other'),/INVALID_DECISION/);
  assert.equal((await rpc('respond',second.id,'accept')).status,'accepted');
  await assert.rejects(rpc('respond',second.id,'accept'),/NOT_FOUND/);
  assert.equal((await rpc('friends'))[0].userId,b);
  await assert.rejects(invite(c),/NOT_FOUND/);
  await assert.rejects(invite(b,'chess'),/INVALID_GAME/);
  const one=await invite(b);
  await assert.rejects(invite(b),/INVITE_PENDING/);
  await assert.rejects(rpc('answer',one.id,'accept'),/NOT_FOUND/);
  await as(c);
  await assert.rejects(rpc('answer',one.id,'accept'),/NOT_FOUND/);
  await assert.rejects(rpc('remove',b),/NOT_FOUND/);
  assert.deepEqual(await rpc('invites'),[]);
  await as(b);
  for(const table of ['friend_links','friend_games']){
    assert.equal(await sql('select count(*)::int as value from private_community.'+table),0);
  }
  assert.equal((await rpc('invites'))[0].direction,'incoming');
  assert.equal((await rpc('answer',one.id,'accept')).status,'accepted');
  await assert.rejects(rpc('answer',one.id,'accept'),/NOT_FOUND/);
  const two=await invite(a);
  await as(a);
  assert.equal((await rpc('answer',two.id,'decline')).status,'declined');
  const three=await invite(b);
  await db.exec("reset role; update private_community.friend_games set created_at=now()-interval '20 minutes',expires_at=now()-interval '5 minutes'");
  await as(b);
  assert.equal((await rpc('invites'))[0].status,'expired');
  await assert.rejects(rpc('answer',three.id,'accept'),/EXPIRED/);
  await invite(a);
  await db.exec('reset role');
  await sql('insert into private_community.account_admin_state values($1,now())',[c]);
  await as(c);
  await assert.rejects(rpc('friends'),/PROFILE_REQUIRED/);
  await as(a);
  assert.deepEqual(await rpc('search',null,null,'carol'),[]);
  await rpc('remove',b);
  await as(b);
  assert.deepEqual(await rpc('friends'),[]);
  assert.deepEqual(await rpc('invites'),[]);
  console.log('PASS friends RPC, RLS, requests, invites, expiry and removal');
} catch(e) { console.error(e.code,e.message,e.where,e.stack?.match(/friends-db.mjs:\d+/)?.[0]);process.exitCode=1; }
finally {await db.close();}
