import test from 'node:test';
import assert from 'node:assert/strict';
import {readDirectRoom,gameAccountHref,parseAccountInvite,buildSafeInviteDestination,validateStoredInvite,bindPendingInviteToUser,savePendingInvite,loadPendingInvite} from '../../js/auth-invite-return.js';
import {loginLocation,invitation,validateReturn,directDestination} from '../../preview/multiplayer/join-return.js';
const room='fedcb123-0000-4000-8000-000000000abc', invite='fedcb123-0000-4000-8000-000000000def';
for(const [tag,game] of [['games','xo'],['chess','chess'],['battleship','battleship']]){
  const query='?room='+room+(tag==='battleship'?'':'&invite='+invite), path=(tag==='games'?'tic-tac-toe':tag)+'.html';
  test('exact direct login return for '+game,()=>{
    const raw=readDirectRoom(tag,query,'');
    const href=gameAccountHref(tag,query,'');assert.ok(href.startsWith('account.html?from='+tag+'#direct='));
    const u=new URL(href,'http://fixture.test/'), parsed=parseAccountInvite(u.search,u.hash,0);
    assert.equal(buildSafeInviteDestination(parsed.invite,1),path+query);
    const s=new Map();const store={getItem:k=>s.get(k),setItem:(k,v)=>s.set(k,v),removeItem:k=>s.delete(k)};
    savePendingInvite(store,parsed.invite);assert.equal(bindPendingInviteToUser(store,'one',1).ok,true);
    assert.equal(loadPendingInvite(store,2,'two').reason,'ACCOUNT_MISMATCH');assert.equal(s.size,0);
    assert.equal(validateStoredInvite({...parsed.invite,code:'000034'},1).ok,false);
    assert.equal(validateStoredInvite(parsed.invite,600001).ok,false);
    const q=loginLocation('/'+path+query).slice(6), local=invitation(q,'');
    const expected={path:'/'+path,game,...raw};
    assert.deepEqual(validateReturn(local),expected);assert.equal(directDestination(expected),'/'+path+query);
    for(const patch of [{code:'000034'},{redirect:'//outside.test'},{inviteId:'000034'}])assert.equal(validateReturn({...expected,...patch}),null);
    for(const suffix of ['&x=y','&room='+room,'#join=xo.'+room+'.000034','&invite='+invite]){
      assert.equal(readDirectRoom(tag,query+suffix,''),null);
      assert.equal(gameAccountHref(tag,query+suffix,''),null);
    }
    assert.equal(invitation(q,'#join='+game+'.'+room+'.000034'),null);
    assert.equal(gameAccountHref(tag,query,'#join='+game+'.'+room+'.000034'),null);
    assert.equal(parseAccountInvite(u.search+'&redirect=https://outside.test',u.hash).status,'invalid');
    assert.equal(parseAccountInvite(u.search+'&flow=recovery',u.hash).status,'recovery_blocked');
    assert.equal(buildSafeInviteDestination({...parsed.invite,path:'//outside.test'},1),null);
  });
}
test('distinct private UUID schema for each game; friends hub is not a game return',()=>{
  for(const [tag,q] of [['games','?room='+room],['chess','?room='+room],['battleship','?room='+room+'&invite='+invite],['friends','?room='+room+'&invite='+invite],['games','?room='+room+'&invite=000034']]){
    assert.equal(gameAccountHref(tag,q,''),null);
    assert.equal(loginLocation('/'+tag+'.html'+q),'/login');
  }
});
