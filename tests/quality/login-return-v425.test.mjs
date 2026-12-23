import assert from 'node:assert/strict';
import test from 'node:test';
import {invitation,loginLocation,validateReturn,withinLifetime,loginLifetime,handoffLifetime}
  from '../../preview/multiplayer/join-return.js';

const roomId='abcde123-0000-4000-8000-000000000abc';
const xo='#join=xo.'+roomId+'.000034';
const sea=xo.replace('xo','battleship');

test('each login tag owns exactly one path and game, leading zeros preserved',()=>{
  for(const [path,game,fragment] of [['/friends.html','xo',xo],['/tic-tac-toe.html','xo',xo],
      ['/battleship.html','battleship',sea],['/chess.html','chess',xo.replace('xo','chess')]]){
    const search=loginLocation(path).slice('/login'.length);
    const expected={game,path,roomId,code:'000034'};
    assert.deepEqual(invitation(search,fragment),expected);
    assert.deepEqual(validateReturn({...expected,redirect:'//other.example'}),expected);
    assert.equal(invitation(search,fragment===xo?sea:xo),null);
  }
});

test('no external, ambiguous, encoded, malformed or unpinned return',()=>{
  const valid=invitation('?from=games',xo);
  for(const path of ['//other.example','/\\other.example','https://other.example/games.html',
      '/%2fgames.html','/account.html','/games.html?next=any','/games.html/','/games.html#foo','/games.html\n']){
    assert.equal(loginLocation(path),'/login');
    assert.equal(validateReturn({...valid,path}),null);
  }
  for(const search of ['','?from=other','?from=games&from=games','?from=games&next=//other.example','?from=%67ames']){
    assert.equal(invitation(search,xo),null);
  }
  for(const fragment of [xo+'\n',xo+'#',xo+'.',xo+'0',xo.replace(roomId,'bad'),xo.replace('000034','12a456'),
      xo.replace('000034','１２３４５６'),xo.replace('xo','other'),'#join=xo.000034']){
    assert.equal(invitation('?from=games',fragment),null);
  }
  for(const patch of [{code:34},{roomId:' '+roomId},{code:'１２３４５６'},{game:'battleship'},{roomId:null}]){
    assert.equal(validateReturn({...valid,...patch}),null);
  }
  assert.equal(validateReturn(null),null);
});

test('login and one-use handoff expire at the boundary and reject clock rollback',()=>{
  for(const ttl of [loginLifetime,handoffLifetime]){
    assert.equal(withinLifetime(100,99,ttl),false);
    assert.equal(withinLifetime(100,100+ttl-1,ttl),true);
    assert.equal(withinLifetime(100,100+ttl,ttl),false);
    assert.equal(withinLifetime(100,NaN,ttl),false);
  }
});
