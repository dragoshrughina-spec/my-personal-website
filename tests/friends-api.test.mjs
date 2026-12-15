import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';

import { friendsRpc, observeFriendsAuth } from '../js/friend-session.js';

const src = await readFile(new URL('../js/friends-api.js',import.meta.url),'utf8');
function facade(client) {
  const window={};
  runInNewContext(src.replace(/^import .*$/gm,'').replace('export const','const'),
    {client,window,friendsRpc,observeFriendsAuth});
  return window.DragosFriendsAPI;
}

test('browser facade routes all methods and limits error disclosure', async () => {
  const current={user:{id:'00000000-0000-4000-8000-000000000001'}};
  const client = {auth:{
    onAuthStateChange(fn){fn('INITIAL_SESSION',current)},
    getSession: async()=>({data:{session:current}})
  }};
  const api = facade(client);
  const target='00000000-0000-4000-8000-000000000002';
  const handle='alice', decision='accept', game_id='games/tic-tac-toe-online.js';
  for (const [method,operation,args] of [
    ['searchUsers','search',{handle}],['listFriends','friends',{}],
    ['sendFriendRequest','send',{handle}],['listFriendRequests','requests',{}],
    ['respondToFriendRequest','respond',{target,decision}],['removeFriend','remove',{target}],
    ['createGameInvite','invite',{target,game_id}],['listGameInvites','invites',{}],
    ['respondToGameInvite','answer',{target,decision}]
  ]) {
    client.rpc=async(name,payload)=>({data:[name,{...payload}]});
    const result=await api[method](...Object.values(args));
    assert.equal(result.ok,true);
    assert.deepEqual(result.data,['friends_mvp',{operation,...args}]);
  }
  for(const [method,args,expected] of [
    ['listBlockedUsers',[],{p_action:'list'}],
    ['listBlockedUsers',[target],{p_action:'list',p_after:target}],
    ['blockUser',[target],{p_action:'block',p_peer:target}],
    ['unblockUser',[target],{p_action:'unblock',p_peer:target}]
  ]) {
    assert.deepEqual((await api[method](...args)).data,['friend_blocks',expected]);
    assert.equal((await api[method]('bad-id')).error.code,'INVALID_INPUT');
  }
  assert.equal((await api.removeFriend('x')).error.code,'INVALID_INPUT');
  client.rpc=async()=>({error:{code:'P0001',message:'PAIR_EXISTS'}});
  assert.equal((await api.sendFriendRequest(handle)).error.code,'PAIR_EXISTS');
  client.rpc=async()=>({error:{code:'P0001',message:'RATE_LIMITED'}});
  assert.equal((await api.sendFriendRequest(handle)).error.code,'RATE_LIMITED');
  client.rpc=async()=>{throw Error('private details')};
  assert.equal((await api.listFriends()).error.code,'REQUEST_FAILED');
  client.auth.getSession=async()=>({data:{session:null}});
  assert.equal((await api.listFriends()).error.code,'AUTH_REQUIRED');
});

const uid = n => '00000000-0000-4000-8000-' + String(n).padStart(12,'0');
const session = n => n ? {user:{id:uid(n)}} : null;
const writes = [
  ['block', api => api.blockUser(uid(4))],
  ['unblock', api => api.unblockUser(uid(4))],
  ['settings', (_,client) => friendsRpc(client,'friend_notification_settings',{p_friends:true,p_games:false})],
  ['send', api => api.sendFriendRequest('alice')],
  ['respond', api => api.respondToFriendRequest(uid(4),'accept')],
  ['remove', api => api.removeFriend(uid(4))],
  ['invite', api => api.createGameInvite(uid(4),'games/tic-tac-toe-online.js')],
  ['answer', api => api.respondToGameInvite(uid(4),'decline')],
  ['move', (_,client) => friendsRpc(client,'play_friend_move',{p_invite_id:uid(4),p_cell:0,p_revision:0})],
  ...['read','read_all'].map(action => [action, (_,client) => friendsRpc(client,'friend_notifications',
    action === 'read' ? {p_action:action,p_id:uid(4)} : {p_action:action})])
];

function fixture() {
  let active = 1, emit;
  const calls = [];
  const client = {
    auth: {
      onAuthStateChange(fn) { emit=fn; fn('INITIAL_SESSION',session(active)); },
      getSession: async()=>({data:{session:session(active)}})
    },
    rpc(name,args) { calls.push({active,name,args}); return Promise.resolve({data:true}); }
  };
  const api = facade(client);
  function change(id) { active=id; emit(id ? 'SIGNED_IN':'SIGNED_OUT',session(id)); }
  return {client,api,change,calls};
}

for (const [label,sequence] of [
  ['A → B',[2]],['A → logout',[null]],['A → B → A',[2,1]],
  ['A → logout → A',[null,1]],['A → B → C',[2,3]]
]) {
  test('S-01: cancel all Friends writes before dispatch on '+label, async () => {
    const {client,api,change,calls}=fixture();
    const gate=Promise.withResolvers();
    let started=0;
    client.auth.getSession=()=>{started++;return gate.promise};
    const waiting=writes.map(([,perform])=>perform(api,client).then(result=>result.error?.code,e=>e.code));
    assert.equal(started,writes.length);
    for (const id of sequence) change(id);
    gate.resolve({data:{session:session(sequence.at(-1))}});
    assert.deepEqual(await Promise.all(waiting),writes.map(()=>'AUTH_REQUIRED'));
    assert.equal(calls.length,0);
  });
}

test('S-01: reject mismatched getSession even without an auth event',async()=>{
  const {client,api,calls}=fixture();
  client.auth.getSession=async()=>({data:{session:session(2)}});
  assert.equal((await api.sendFriendRequest('alice')).error.code,'AUTH_REQUIRED');
  assert.equal(calls.length,0);
});

test('S-01: pin the checked JWT, abort in flight, discard late success, allow the new session',async()=>{
  const {client,api,change}=fixture();
  const dispatched=Promise.withResolvers(),response=Promise.withResolvers();
  let signal,header;
  client.auth.getSession=async()=>({data:{session:{...session(1),access_token:'fixture-A'}}});
  client.rpc=()=>({
    setHeader(k,v){header=[k,v];return this},
    abortSignal(s){signal=s;return this},
    then(resolve,reject){dispatched.resolve();return response.promise.then(resolve,reject)}
  });
  const action=api.sendFriendRequest('alice');
  await dispatched.promise;
  assert.deepEqual(header,['Authorization','Bearer fixture-A']);
  change(2);
  assert.equal(signal.aborted,true);
  response.resolve({data:{status:'pending'}});
  const result=await action;
  assert.equal(result.error.code,'AUTH_REQUIRED');
  assert.equal(result.data,null);
  client.auth.getSession=async()=>({data:{session:session(2)}});
  client.rpc=async()=>({data:true});
  assert.equal((await api.sendFriendRequest('alice')).ok,true);
});
