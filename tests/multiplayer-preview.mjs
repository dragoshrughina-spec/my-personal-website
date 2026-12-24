// node tests/multiplayer-preview.mjs ABSOLUTE_PGLITE_PATH CHROMIUM_EXECUTABLE
// No intercepted SDK or fake RPC replies. Three isolated sessions use one
// loopback HTTP preview and a single disposable PostgreSQL database (PGlite).
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { startPreview } from '../preview/multiplayer.mjs';
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright');
const engine=process.argv[2];
for (const lan of ['0.0.0.0','127.0.0.1','192.168.1.4']) {
  await assert.rejects(startPreview({engine,lan,port:0}),/LAN requires/);
}
const preview=await startPreview({engine,port:0});
const {origin,invitations}=preview;
let browser;
const errors=[];
try {
  assert.match(origin,/^http:\/\/127\.0\.0\.1:\d+$/);
  const post=(path,body,source=origin)=>fetch(origin+'/api/'+path,{method:'POST',
    headers:{Origin:source,'Content-Type':'application/json'},body:JSON.stringify(body)});
  assert.equal((await post('me',{})).status,401);
  assert.equal((await post('login',{code:'invalid'})).status,403);
  assert.equal((await post('login',{code:invitations.alice},'http://localhost:4300')).status,403);
  for (const path of ['/access.txt','/.demo-files.json','/js/demo-pixel.js','/admin.html','/js/offline.js']) {
    const res=await fetch(origin+path,{redirect:'manual'});
    assert.ok([303,404].includes(res.status));
  }
  browser=await chromium.launch({headless:true,executablePath:process.argv[3]});
  const see=(p,selector,text)=>p.locator(selector).filter({hasText:text}).first().waitFor();
  const click=(p,selector,text)=>p.locator(selector+' button').filter({hasText:text}).first().click();
  const ready=p=>see(p,'#friendsGlobalBanner','Раздел друзей готов');
  async function login(username,width) {
    const ctx=await browser.newContext({locale:'ru-RU',viewport:{width,height:840},serviceWorkers:'block'});
    ctx.setDefaultTimeout(9000);
    await ctx.route('**/*',route=>{
      if(new URL(route.request().url()).origin===origin) return route.continue();
      errors.push('External URL');
      return route.abort();
    });
    const page=await ctx.newPage();
    page.on('pageerror',e=>errors.push(e.message));
    page.on('response',r=>{ if(r.status()>=400) errors.push(r.status()+' '+new URL(r.url()).pathname); });
    await page.goto(origin);
    await page.fill('input[name=code]',invitations[username]);
    await page.click('form button');
    await ready(page);
    await see(page,'.account-entry','@'+username);
    assert.equal(await page.evaluate(()=>document.cookie),'');
    const session=(await ctx.cookies()).find(c=>c.name==='dragos_preview');
    assert.ok(session?.httpOnly && session.sameSite==='Strict');
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    return page;
  }
  const a=await login('alice',1280);
  const b=await login('bobby',390);
  const c=await login('carol',320);
  assert.equal((await post('login',{code:invitations.alice})).status,403);
  const rpc=(page,name,args={})=>page.evaluate(async({name,args})=>{
    const {client}=await import('./js/community-session.js');
    return client.rpc(name,args);
  },{name,args});
  assert.equal((await rpc(c,'admin_pixel',{p_action:'list'})).error.code,'INVALID_REQUEST');
  assert.equal((await rpc(c,'friends_mvp',{operation:'friends',user_id:'x'})).error.code,'INVALID_REQUEST');
  const identity=await c.context().request.post(origin+'/api/rpc',{headers:{origin,'X-Preview-Player':'wrong-id'},
    data:{name:'friends_mvp',args:{operation:'friends'}}});
  assert.equal(identity.status(),401);
  await a.fill('#userSearchInput','@bobby');
  await a.click('#userSearchSubmit');
  await click(a,'#userSearchResults','Добавить');
  await see(a,'#outgoingRequestsList','@bobby');
  await b.reload();
  await see(b,'#incomingRequestsList','@alice');
  await see(b,'#friendAlertCount','1');
  await b.click('#friendAlerts');
  await see(b,'#friendInboxList','@alice');
  await b.click('#friendInboxClose');
  await click(b,'#incomingRequestsList','Принять');
  await see(b,'#friendsList','@alice');
  await a.reload();
  await see(a,'#friendsList','@bobby');
  assert.match(await a.textContent('#inviteFriendSelect'),/@bobby/);
  await a.selectOption('#inviteFriendSelect',{index:0});
  await a.click('#quickGameInviteSubmit');
  await see(a,'#outgoingGameInvites','@bobby');
  await b.reload();
  const pending=(await rpc(a,'room_invites')).data[0];
  assert.ok(pending?.roomId && pending.id!==pending.roomId);
  const matchUrl=origin+'/tic-tac-toe.html?room='+pending.roomId+'&invite='+pending.id;
  await click(b,'#incomingGameInvites','Принять');
  await b.waitForURL(matchUrl);
  await see(b,'#netStatus','Ход соперника');
  await a.reload();
  await a.locator('#outgoingGameInvites button').filter({hasText:'Открыть партию'}).click();
  await a.waitForURL(matchUrl);
  await see(a,'#netStatus','Твой ход');
  const invitation=(await rpc(a,'friends_mvp',{operation:'invites'})).data[0];
  assert.equal(invitation.id,pending.id);
  const outsider=await rpc(c,'friend_room',{p_invite_id:invitation.id});
  assert.equal(outsider.error.message,'NOT_FOUND');
  for(const [p,cell,mark] of [[a,4,'x'],[b,0,'o'],[a,2,'x'],[b,1,'o'],[a,6,'x']]) {
    await see(p,'#netStatus','Твой ход');
    const target=p.locator('#netBoard button').nth(cell);
    await target.click();
    for(const viewer of [a,b]){
      await viewer.waitForFunction(([idx,value])=>document.querySelectorAll('#netBoard button')[idx]?.classList.contains(value),[cell,mark]);
    }
  }
  await see(a,'#netStatus','Ты победил');
  assert.equal((await rpc(a,'friend_match_record')).data.wins,1);
  assert.equal((await rpc(b,'friend_match_record')).data.losses,1);
  // The aggregate visible in the profile replaces the old embedded dialog record.
  await a.goto(origin+'/account.html');
  const wins=a.locator('[data-stat-game="xo"] .player-stat-metric').filter({hasText:'Победы'});
  await wins.locator('dd').filter({hasText:/^1$/}).waitFor();
  await a.goto(matchUrl);
  await a.locator('#netAgain:enabled').waitFor();
  await a.click('#netAgain');
  await a.waitForURL(u=>u.pathname==='/tic-tac-toe.html' && u.searchParams.get('room')!==pending.roomId);
  const rematchId=new URL(a.url()).searchParams.get('room');
  const rematchInvite=new URL(a.url()).searchParams.get('invite');
  assert.ok(rematchId && rematchInvite);
  assert.notEqual(rematchInvite,invitation.id);
  const rematch=(await rpc(a,'game_room',{p_game:'xo',p_action:'get',p_room:rematchId})).data;
  assert.equal(rematch.via,'friend'); assert.equal(rematch.status,'waiting');
  await Promise.all([a.goto(origin+'/friends.html'),b.goto(origin+'/friends.html')]);
  await see(a,'#outgoingGameInvites','Ожидает ответа');
  await b.reload();
  await click(b,'#incomingGameInvites','Отклонить');
  await see(b,'#incomingGameInvites','Отклонено');
  const declined=(await rpc(b,'friends_mvp',{operation:'invites'})).data[0];
  assert.equal(declined.status,'declined');
  assert.notEqual(declined.id,invitation.id);
  assert.equal((await rpc(b,'friend_match_record')).data.losses,1);
  await a.click('#friendsRefresh');
  await see(a,'#outgoingGameInvites','Отклонено');
  await click(a,'#friendsList','Профиль');
  await a.click('#profileBlockButton');
  await see(a,'#profileDialogStatus','приостановит');
  await a.click('#profileBlockButton');
  await see(a,'#friendBlocksResult','Контакт заблокирован');
  assert.equal((await rpc(b,'friends_mvp',{operation:'friends'})).data.length,0);
  const blockedInvite=await b.evaluate(({user,gameId})=>window.DragosFriendsAPI.createGameInvite(user.userId,gameId),declined);
  assert.deepEqual(blockedInvite,{ok:false,data:null,error:{code:'NOT_FOUND'}});
  await b.reload();
  await ready(b);
  assert.equal(await b.textContent('#countFriends'),'0');
  await a.click('#friendBlocksOpen');
  await see(a,'#friendBlocksList','@bobby');
  await a.click('#friendBlocksList button');
  await see(a,'#friendBlocksList button','Подтвердить снятие');
  await a.click('#friendBlocksList button');
  await see(a,'#friendBlocksResult','Твоя блокировка снята');
  await see(a,'#friendsList','@bobby');
  await b.click('#friendsRefresh');
  await see(b,'#friendsList','@alice');
  await see(b,'#incomingGameInvites','Отклонено');
  assert.equal((await rpc(b,'friend_match_record')).data.losses,1);

  await a.goto(origin+'/chats.html');
  await a.fill('#chatSend [name=message]','Привет, @bobby!');
  await a.click('#chatSend [type=submit]');
  await see(a,'#chatMessages','@bobby!');
  await b.goto(origin+'/chats.html');
  await see(b,'#chatMessages','Тебя упомянули');
  await b.click('#chatMessages .chat-answer');
  await b.fill('#chatSend [name=message]','Привет в ответ!');
  await b.click('#chatSend [type=submit]');
  await see(b,'#chatMessages','Привет в ответ!');
  await a.click('#publicRoom');
  await see(a,'#chatMessages','Ответ тебе');
  const chatColor=async(page,text)=>page.locator('#chatMessages li').filter({has:page.locator('p').filter({hasText:text})})
    .evaluate(row=>getComputedStyle(row).backgroundColor);
  const blue='rgb(220, 236, 255)',yellow='rgb(255, 241, 172)',gray='rgb(237, 240, 242)';
  assert.equal(await chatColor(a,'Привет, @bobby!'),blue);
  assert.equal(await chatColor(b,'Привет, @bobby!'),yellow);
  assert.equal(await chatColor(a,'Привет в ответ!'),yellow);
  assert.equal(await chatColor(b,'Привет в ответ!'),blue);
  await a.fill('#chatSend [name=message]','Просто сообщение');
  await a.click('#chatSend [type=submit]');
  await see(a,'#chatMessages','Просто сообщение');
  await b.click('#publicRoom');
  await see(b,'#chatMessages','Просто сообщение');
  assert.equal(await chatColor(a,'Просто сообщение'),blue);
  assert.equal(await chatColor(b,'Просто сообщение'),gray);
  console.log('PASS HTTP + PostgreSQL: 1280/390, own blue, other gray, incoming mention and reply yellow');
  await click(a,'#chatRooms','Чат легенд');
  await a.fill('#chatSend [name=message]','Только для участников');
  await a.click('#chatSend [type=submit]');
  await see(a,'#chatMessages','Только для участников');
  await c.goto(origin+'/chats.html');
  await c.locator('#chatSend:not([hidden])').waitFor();
  assert.equal(await c.locator('#chatRooms button').count(),1);
  assert.equal(await c.evaluate(async()=> (await (await import('./js/data.js')).chatRequest('legend')).messages.length),0);

  const board=(await rpc(a,'pixel_board')).data;
  assert.ok(board.canPlay && board.size===100 && board.revision===0);
  await a.goto(origin+'/pixel.html');
  await b.goto(origin+'/pixel.html');
  await see(a,'#pixelStats','Ходов 0');
  await see(b,'#pixelStats','Ходов 0');
  await a.locator('#pixelBoard').click();
  await a.locator('#pixelPalette button').nth(2).click();
  await a.click('#pixelPlace');
  await see(a,'#pixelStats','Мои 1');
  await b.click('#pixelRefresh');
  await see(b,'#pixelStats','Ходов 1');
  const changed=(await rpc(b,'pixel_board',{p_event:board.eventId,p_since:0})).data;
  assert.equal(changed.cells.length,1);
  assert.equal(changed.cells[0][2],2);
  const color=await b.locator('#pixelBoard').evaluate((el,[x,y])=>{
    const at=n=>Math.floor((n+0.5)*el.width/100);
    return [...el.getContext('2d').getImageData(at(x),at(y),1,1).data];
  },changed.cells[0]);
  assert.deepEqual(color,[137,141,144,255]);
  assert.equal((await rpc(b,'pixel_stats',{p_event:board.eventId})).data.total,1);
  assert.equal((await rpc(a,'pixel_stats',{p_event:board.eventId})).data.mine,1);
  await b.click('#demo button');
  await b.waitForURL(origin+'/login');
  assert.equal((await b.context().request.post(origin+'/api/me',{headers:{origin},data:{}})).status(),401);
  assert.equal((await rpc(a,'pixel_stats',{p_event:board.eventId})).data.mine,1);
  assert.deepEqual(errors,[]);
  console.log('PASS multiplayer preview: 3 contexts, auth, origin, requests, alerts, invitation, private match, rematch/decline, isolation, block/refusal/unblock, chat, reply, mention, Pixel Battle, logout');
} finally {await browser?.close();await preview.close();}
