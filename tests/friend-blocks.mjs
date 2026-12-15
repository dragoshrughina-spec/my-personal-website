// Local PGlite only, migrate over both an existing friendship and an existing request.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {migrations} from './fixtures/friends-migrations.mjs';

const {PGlite}=await import(pathToFileURL(process.argv[2]));
const db=new PGlite();
const uid=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const [a,b,c,d]=[1,2,3,4].map(uid);
const scalar=async (sql,params=[])=>Object.values((await db.query(sql,params)).rows[0])[0];
const load=async path=>db.exec(await readFile(path,'utf8'));
const login=async id=>{
  await db.exec('reset role');
  await scalar("select set_config('test.uid',$1,false)",[id]);
  await db.exec('set role authenticated');
};
const block=(action,peer=null,after=null)=>scalar(
  'select public.friend_blocks(p_action=>$1,p_peer=>$2,p_after=>$3)',[action,peer,after]);
const social=(op,handle=null,target=null,decision=null,game=null)=>
  scalar('select public.friends_mvp($1,$2,$3,$4,$5)',[op,handle,target,decision,game]);
const inbox=(action='list',id=null)=>scalar('select public.friend_notifications($1,$2)',[action,id]);
const game='games/tic-tac-toe-online.js';
const hidden={message:'NOT_FOUND',code:'P0001'};
const empty={items:[],next:null};

try {
  for(const file of ['tests/fixtures/friends-auth.sql','preview/schema.sql','tests/fixtures/friends-schema.sql']) await load(file);
  for(let i=1;i<=36;i++){
    await db.query("insert into auth.users(id,email_confirmed_at,email) values($1,now(),$2)",[uid(i),'person'+i+'@example.invalid']);
    await db.query("insert into public.community_profiles(user_id,username,display_name,avatar) values ($1,$2,$2,'🐾')",[uid(i),'user'+i]);
  }
  const start=migrations.indexOf('20261215050000_friend_blocks.sql');
  assert.ok(start>0);
  for(const name of migrations.slice(0,start)) await load('supabase/migrations/'+name);
  await login(a);
  const link=await social('send','user2');
  const pending=await social('send','user3');
  await login(b);
  await social('respond',null,link.id,'accept');
  const invite=await social('invite',null,a,null,game);
  const alert=(await inbox()).items[0];
  await db.exec('reset role');
  for(const name of migrations.slice(start)) await load('supabase/migrations/'+name);
  assert.equal(await scalar("select relrowsecurity from pg_class where oid='private_community.friend_blocks'::regclass"),true);
  for(const role of ['anon','service_role']){
    await db.exec('set role '+role);
    await assert.rejects(block('list'),/permission denied/);
    await assert.rejects(block('block',a),/permission denied/);
    await db.exec('reset role');
  }
  await login(a);
  for(const sql of ['select * from private_community.friend_blocks','insert into private_community.friend_blocks default values',
    'update private_community.friend_blocks set lifted_at=now()']) {
    await assert.rejects(db.exec(sql),/permission denied/);
  }
  await assert.rejects(block('block',a),/SELF_REQUEST/);
  await assert.rejects(block('block',uid(999)),hidden);
  for(const args of [['block'],['unblock'],['block',b,c],['list',b],['ignore',b],[null,b]]) {
    await assert.rejects(block(...args),/INVALID_OPERATION/);
  }
  assert.equal((await social('friends'))[0].userId,b);
  assert.equal((await social('invites'))[0].id,invite.id);
  assert.deepEqual(await block('block',b),{userId:b,status:'blocked'});
  const page=await block('list');
  assert.equal(page.items[0].username,'user2');
  assert.deepEqual(Object.keys(page.items[0]).sort(),['blockedAt','userId','username']);
  assert.ok(Number.isFinite(Date.parse(page.items[0].blockedAt)));
  await block('block',b);
  assert.deepEqual(await block('list'),page,'retry cannot create a duplicate block');
  await assert.rejects(social('answer',null,invite.id,'accept'),hidden);
  for(const [id,other,username] of [[a,b,'user2'],[b,a,'user1']]){
    await login(id);
    assert.deepEqual(await social('search',username),[]);
    await assert.rejects(social('send',username),hidden);
    assert.deepEqual(await social('friends'),[]);
    assert.deepEqual(await social('invites'),[]);
    await assert.rejects(social('invite',null,other,null,game),hidden);
    await assert.rejects(social('remove',null,other),hidden);
    await assert.rejects(scalar('select public.friend_match_record($1)',[other]),hidden);
    assert.deepEqual(await inbox(),{items:[],unread:0});
  }
  await assert.rejects(inbox('read',alert.id),hidden);
  assert.deepEqual(await inbox('read_all'),{items:[],unread:0});
  assert.deepEqual(await block('list'),empty);
  await assert.rejects(block('unblock',a),hidden);
  await login(c);
  assert.deepEqual(await block('list'),empty);
  assert.equal((await social('search','user2'))[0].userId,b,'third party unaffected');
  await assert.rejects(block('unblock',b),hidden);
  await block('block',a);
  assert.deepEqual(await social('requests'),[]);
  await assert.rejects(social('respond',null,pending.id,'accept'),hidden);
  await login(a);
  assert.deepEqual(await social('requests'),[]);
  await db.exec('reset role');
  await db.query("update public.community_profiles set username='renamed' where user_id=$1",[b]);
  await db.query("update public.community_profiles set username='user2' where user_id=$1",[d]);
  await login(a);
  assert.deepEqual(await block('list'),page,'the snapshot does not disclose a new handle');
  assert.deepEqual(await social('search','renamed'),[]);
  assert.equal((await social('search','user2'))[0].userId,d);
  assert.deepEqual(await block('unblock',b),{userId:b,status:'unblocked'});
  assert.deepEqual(await block('list'),empty);
  assert.equal((await social('friends'))[0].username,'renamed');
  assert.equal((await social('invites'))[0].expiresAt,invite.expiresAt);
  await social('answer',null,invite.id,'accept');
  await login(b);
  assert.ok((await inbox()).items.some(x=>x.id===alert.id && !x.read));
  const room=()=>scalar('select public.friend_room($1)',[invite.id]);
  const before=await room();
  await block('block',a);
  await assert.rejects(room(),hidden);
  await assert.rejects(scalar('select public.play_friend_move($1,0,0)',[invite.id]),hidden);
  await login(a);
  await assert.rejects(room(),hidden);
  await block('block',b);
  assert.equal((await block('list')).items[0].username,null);
  await login(b);
  await block('unblock',a);
  await assert.rejects(room(),hidden);
  await login(a);
  await block('unblock',b);
  assert.equal(before.mark,'X');
  assert.deepEqual(await room(),{...before,mark:'O'},'opponent has the same game and its own mark');
  await login(b);
  assert.deepEqual(await room(),before,'no room reset, deadline extension or move');
  await login(c);
  await block('unblock',a);
  assert.equal((await social('requests'))[0].id,pending.id);
  await block('block',d);
  await login(d);
  await assert.rejects(social('send','user3'),hidden);
  await login(c);
  for(let i=5;i<=36;i++) await block('block',uid(i));
  const first=await block('list');
  assert.equal(first.items.length,30);
  assert.equal(first.next,first.items.at(-1).userId);
  const second=await block('list',null,first.next);
  assert.equal(second.next,null);
  assert.equal(new Set([...first.items,...second.items].map(x=>x.userId)).size,33);
  await db.exec('reset role');
  assert.equal(await scalar('select count(*)::int from private_community.friend_links'),2);
  await db.query("update auth.users set banned_until=now()+interval '1 hour' where id=$1",[c]);
  await login(c);
  for(const op of ['list','block','unblock']) await assert.rejects(block(op,op==='list'?null:d),/PROFILE_REQUIRED/);
  console.log('PASS blocks: grants/RLS, self, both directions, ownership, search/requests, room, history, unread, username reuse, pagination, suspension');
} catch (e) {
  console.error(e.code,e.message.slice(0,240),e.stack?.match(/friend-blocks.mjs:\d+/)?.[0]);
  process.exitCode=1;
} finally { await db.close(); }
