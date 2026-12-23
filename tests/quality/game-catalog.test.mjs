import test from 'node:test';
import assert from 'node:assert/strict';
import {legacyXO} from '../../js/game-catalog.js';
import {parseAccountInvite,buildSafeInviteDestination} from '../../js/auth-invite-return.js';
import {loginLocation,invitation,directDestination} from '../../preview/multiplayer/join-return.js';

const room='11111111-1111-4111-8111-111111111111', invite='22222222-2222-4222-8222-222222222222';
const direct='?room='+room+'&invite='+invite,code='#join=xo.'+room+'.000034',xo='tic-tac-toe.html';

test('only unambiguous legacy XO URLs have a destination',()=>{
  assert.equal(legacyXO('','#game'),xo);
  assert.equal(legacyXO('',code),xo+code);
  assert.equal(legacyXO('?room='+room,''),xo+'?room='+room);
  assert.equal(legacyXO(direct,''),xo+direct);
  for(const q of ['','?room=1','?invite='+invite,direct+'&room='+room,direct+'&next=//example.invalid','?flow=recovery'])
    assert.equal(legacyXO(q,''),null);
  for(const h of ['#join=chess.'+room+'.000034',code+'0','#direct='+room,'#join=xo.'+room+'.00%30034'])
    assert.equal(legacyXO('',h),null);
  assert.equal(legacyXO(direct,code),null);
  assert.equal(legacyXO('?redirect=//example.invalid',code),null);
});

test('previous invite storage and login URLs normalize to the fixed XO path',()=>{
  const entry=parseAccountInvite('?from=games',code,10).invite;
  assert.equal(buildSafeInviteDestination({...entry,path:'games.html'},11),xo+code);
  assert.equal(buildSafeInviteDestination({...entry,path:'games.html'},700000),null);
  assert.equal(buildSafeInviteDestination({...entry,path:'//example.invalid'},11),null);
  assert.equal(invitation(loginLocation('/games.html').slice(6),code).path,'/'+xo);
  const from=loginLocation('/games.html'+direct).slice(6);
  assert.equal(directDestination(invitation(from,'')),'/'+xo+direct);
  assert.equal(invitation(from,code),null);
});
