import test from 'node:test';
import assert from 'node:assert/strict';
import { watchChatIdentity } from '../../js/chat-identity.js';

function fixture() {
  let supabase, firebase, read;
  const changes = [];
  const auth = {
    onAuthStateChange(fn) { supabase = fn; return {}; },
    getSession: () => read(),
  };
  const stop=watchChatIdentity({auth},fn=>{firebase=fn;},'owner',actor=>changes.push(actor));
  const current=()=>changes.at(-1);
  return {
    changes,stop,current,owner:user=>firebase(user),
    session(id, event = id ? 'SIGNED_IN' : 'SIGNED_OUT') {
      const session=id ? {user:{id},access_token:id+'-token'} : null;
      read = async () => ({data:{session}});
      supabase(event,session);
    },
    read:fn=>{read=fn;},
  };
}
test('chat waits for both providers, same-user refresh does not erase drafts, no JWT retained',async ()=>{
  const f=fixture();
  f.session('a','INITIAL_SESSION');
  assert.equal(f.changes.length,0);
  f.owner(null);
  assert.equal(await f.current().token(),'a-token');
  f.session('a','TOKEN_REFRESHED');
  assert.equal(f.changes.length,1);
  f.read(async()=>({data:{session:{user:{id:'a'},access_token:'renewed'}}}));
  assert.equal(await f.current().token(),'renewed');
  f.read(async()=>({data:{session:{user:{id:'b'},access_token:'wrong'}}}));
  await assert.rejects(f.current().token(),/AUTH_REQUIRED/);
  f.stop();
  assert.ok(f.current().signal.aborted);
});

test('chat cancels a delayed session read across A → B, A → logout and A → B → A',async()=>{
  for (const sequence of [['b'],[null],['b','a']]) {
    const f=fixture();
    f.owner(null);
    f.session('a');
    let finish;
    f.read(()=>new Promise(resolve=>{finish=resolve;}));
    const first=f.current(), pending=first.token();
    for(const id of sequence) f.session(id);
    assert.ok(first.signal.aborted);
    finish({data:{session:{user:{id:'a'},access_token:'previous'}}});
    await assert.rejects(pending,{name:'AbortError'});
    if(!sequence.at(-1)) assert.equal(f.current().token,null);
  }
});

test('only the Firebase owner takes precedence, revoked owner cannot finish an old action', async()=>{
  const f=fixture();
  f.session('member'); f.owner({uid:'not-owner'});
  assert.equal(await f.current().token(),'member-token');
  let finish;
  f.owner({uid:'owner',getIdToken:()=>new Promise(resolve=>{finish=resolve;})});
  const pending=f.current().token();
  f.owner(null);
  finish('old-owner');
  await assert.rejects(pending,{name:'AbortError'});
  assert.equal(await f.current().token(),'member-token');
});
