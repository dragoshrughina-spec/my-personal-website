import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';

test('browser facade routes all methods and limits error disclosure', async () => {
  const src = await readFile(new URL('../js/friends-api.js', import.meta.url),'utf8');
  const client = {auth:{getSession: async()=>({data:{session:{}}})}};
  const window = {};
  runInNewContext(src.replace(/^import .*$/m,'').replace('export const','const'),{client,window});
  const api = window.DragosFriendsAPI;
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
