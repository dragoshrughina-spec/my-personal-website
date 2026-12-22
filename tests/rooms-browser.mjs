// node tests/rooms-browser.mjs ABSOLUTE_PGLITE_PATH CHROMIUM_EXECUTABLE
// Real HTTP client contract. No v4.2.4 UI, route fulfilment or hosted backend.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createRequire} from 'node:module';
import {startPreview} from '../preview/multiplayer.mjs';

const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright');
const preview=await startPreview({engine:process.argv[2],port:0});
const {origin,invitations}=preview;
let browser;
let external=false;
async function login(user) {
  const context=await browser.newContext({serviceWorkers:'block'});
  context.setDefaultTimeout(12000);
  await context.route('**/*',route=>{
    if(new URL(route.request().url()).origin===origin) return route.continue();
    external=true;
    return route.abort();
  });
  const page=await context.newPage();
  await page.goto(origin);
  await page.fill('input[name=code]',invitations[user]);
  await page.click('form button');
  await page.waitForURL(origin+'/friends.html');
  return page;
}
const rpc=(page,name,args)=>page.evaluate(async ([name,args])=>{
  const {client}=await import('/js/community-session.js');
  return client.rpc(name,args);
},[name,args]);
async function ok(page,name,args) {
  const {data,error}=await rpc(page,name,args);
  assert.equal(error,null);
  assert.ok(data && !data.error);
  return data;
}
const get=(page,room)=>ok(page,'game_room',{p_game:room.game,p_action:'get',p_room:room.roomId});
try {
  browser=await chromium.launch({headless:true,executablePath:process.argv[3]});
  const [a,b,c]=await Promise.all(['alice','bobby','carol'].map(login));
  const link=await ok(a,'friends_mvp',{operation:'send',handle:'bobby'});
  await ok(b,'friends_mvp',{operation:'respond',target:link.id,decision:'accept'});
  const [peer]=await ok(a,'friends_mvp',{operation:'friends'});

  for(const game of ['xo','battleship']){
    // Same host and game, two different routes open together. A stale or
    // "most recent" lookup would take the friend to the non-friend's game.
    const invite=await ok(a,'game_room',{p_action:'invite',p_game:game,p_peer:peer.userId,p_request:randomUUID()});
    const ticket=await ok(a,'game_room',{p_action:'create',p_game:game,p_request:randomUUID()});
    assert.notEqual(ticket.roomId,invite.roomId);
    const inbox=await ok(b,'friend_notifications',{p_action:'list'});
    const notice=inbox.items.find(n=>n.game===game && n.kind==='game_invite');
    assert.equal(notice.roomId,invite.roomId);
    assert.ok(!('code' in notice));
    const accept={p_game:game,p_action:'accept',p_room:notice.roomId,p_request:randomUUID()};
    const enter={p_game:game,p_action:'join',p_room:ticket.roomId,p_code:ticket.code,p_request:randomUUID()};
    const [friend,guest]=await Promise.all([ok(b,'game_room',accept),ok(c,'game_room',enter)]);
    assert.equal(friend.roomId,invite.roomId);
    assert.equal(guest.roomId,ticket.roomId);
    assert.ok(!('code' in guest));
    await Promise.all([a.reload(),c.reload()]);
    assert.equal((await ok(c,'game_room',enter)).replayed,true);
    const viaCode=await get(a,ticket);
    const viaFriend=await get(a,invite);
    assert.notEqual(viaCode.peer,viaFriend.peer);
    assert.equal(viaFriend.peer,peer.userId);
    assert.equal(viaCode.via,'code');
    assert.equal(viaFriend.via,'friend');
    assert.ok(!('code' in viaCode || 'fleet' in viaCode || 'stream' in viaCode));
    for(const [page,other] of [[b,ticket],[c,invite]]){
      const {error}=await rpc(page,'game_room',{p_action:'get',p_game:game,p_room:other.roomId});
      assert.equal(error.message,'NOT_FOUND');
    }
    if(game==='xo'){
      assert.ok(notice.inviteId && notice.inviteId!==notice.roomId);
      assert.equal(notice.inviteId,friend.inviteId);
      assert.equal(viaCode.inviteId,guest.inviteId);
      assert.notEqual(guest.inviteId,friend.inviteId);
      const move=await ok(a,'play_friend_move',{p_invite_id:viaCode.inviteId,p_cell:0,p_revision:0});
      assert.equal(move.roomId,ticket.roomId);
      assert.equal((await ok(c,'friend_room',{p_invite_id:guest.inviteId})).board[0],'X');
      assert.equal((await ok(b,'friend_room',{p_invite_id:friend.inviteId})).revision,0);
    } else {
      assert.ok(!('inviteId' in notice));
      for(const [page,room] of [[b,invite],[c,ticket]]){
        const view=await ok(page,'battleship',{p_action:'snapshot',p_room:room.roomId});
        assert.equal(view.id,room.roomId);
        assert.equal(view.seat,2);
        assert.equal(view.status,'placing');
      }
    }
    console.log('PASS Chromium RPC',game,'separate simultaneous friend and code rooms, exact inbox route, reload and replay');
  }
  assert.equal(external,false);
} finally {
  await browser?.close();
  await preview.close();
}
