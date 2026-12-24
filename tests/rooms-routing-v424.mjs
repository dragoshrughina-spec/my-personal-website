import {anonymousDisabledPolicyClient} from './fixtures/disabled-policy.mjs';
// Chromium: real local admission, isolated fault injection and offline Firebase SDK double.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {startPreview} from '../preview/multiplayer.mjs';

const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright');
const preview=await startPreview({engine:process.argv[2],port:0});
const {origin,invitations}=preview;
let browser;
const errors=[];
// Keep one interception layer per context throughout navigation. Changing page
// routes while RPCs are in flight can dispatch the same request twice.
const rpcHooks=new WeakMap();
async function login(name){
  const context=await browser.newContext({locale:'en-US',serviceWorkers:'block'});
  context.setDefaultTimeout(12000);
  await context.route('**/*',route=>{
    const url=new URL(route.request().url());
    if(url.origin!==origin){
      errors.push('external request');
      return route.abort();
    }
    const hook=rpcHooks.get(context);
    if(hook && url.pathname==='/api/rpc') return hook(route);
    return route.continue();
  });
  const page=await context.newPage();
  page.on('pageerror',e=>errors.push(e.name));
  await page.goto(origin);
  await page.fill('[name=code]',invitations[name]);
  await page.click('form button');
  await page.waitForURL(origin+'/friends.html');
  return page;
}
async function rpc(p,name,args) {
  const result=await p.evaluate(async ([name,args])=>(await import('/js/community-session.js')).client.rpc(name,args),[name,args]);
  assert.equal(result.error,null);
  return result.data;
}
const lobby=async p=>{
  await p.goto(origin+'/battleship.html');
  await p.waitForSelector('#invite:enabled');
};
const id=p=>new URL(p.url()).searchParams.get('room');
const phase=(p,text)=>p.locator('#phase').filter({hasText:text}).waitFor();
const click=async(p,sel)=>{
  await p.waitForSelector('#battleshipGame:not([aria-busy=true])');
  await p.click(sel);
  await p.waitForSelector('#battleshipGame:not([aria-busy=true])');
};

async function admissions(){
  const [a,b]=await Promise.all([login('alice'),login('bobby')]);
  const link=await rpc(a,'friends_mvp',{operation:'send',handle:'bobby'});
  await rpc(b,'friends_mvp',{operation:'respond',decision:'accept',target:link.id});
  await a.reload();
  await a.locator('#friendsList').filter({hasText:'@bobby'}).waitFor();
  await a.click('#quickGameInviteSubmit:enabled');
  await a.locator('#outgoingGameInvites').filter({hasText:'@bobby'}).waitFor();
  await a.reload();
  await a.waitForSelector('#outgoingGameInvites button');
  const [pending]=await rpc(a,'room_invites',{});
  const alert=(await rpc(b,'friend_notifications',{p_action:'list'})).items.find(n=>n.kind==='game_invite');
  assert.ok(pending.roomId && pending.id!==pending.roomId);
  assert.equal(alert.roomId,pending.roomId);
  assert.equal(alert.inviteId,pending.id);
  await a.locator('#outgoingGameInvites button').filter({hasText:'Cancel invitation'}).click();
  await a.locator('#gameInvitesStatus').filter({hasText:'Invitation cancelled'}).waitFor();
  assert.equal((await rpc(b,'game_room',{p_action:'get',p_game:'xo',p_room:pending.roomId})).status,'expired');
  console.log('PASS X/O exact roomId + inviteId, outgoing cancel after F5');
  await a.setViewportSize({width:390,height:844});
  assert.deepEqual(await a.locator('#inviteGameSelect option:enabled').evaluateAll(els=>els.map(el=>el.value)),
    ['games/tic-tac-toe-online.js','battleship','chess']);
  await a.selectOption('#inviteGameSelect','battleship');
  await a.click('#quickGameInviteSubmit:enabled');
  await phase(a,'Invitation sent');
  const first=id(a);
  assert.ok(first);
  await click(a,'#cancel');
  await phase(a,'Game cancelled');
  await a.goto(origin+'/friends.html');
  await a.locator('#friendsList button').filter({hasText:'Invite to play'}).click();
  await a.check('#gameInviteDialog input[value=battleship]');
  await a.click('#inviteDialogSubmitBtn');
  await phase(a,'Invitation sent');
  assert.notEqual(id(a),first);
  await b.click('#friendAlerts');
  const notices=b.locator('#friendInboxList button').filter({hasText:'Battleship'});
  await notices.nth(1).waitFor();
  await notices.first().click();
  await b.waitForSelector('#decline');
  assert.equal(id(b),id(a));const exact=b.url();
  for(const suffix of ['&room='+id(a),'&extra=1','#unexpected']){
    await b.goto(exact+suffix);await b.locator('#seaNotice').filter({hasText:'Invalid room ID'}).waitFor();
    assert.ok(await b.locator('#accept').isHidden());
  }
  await b.goto(exact);await b.waitForSelector('#decline');
  await click(b,'#decline');
  await phase(a,'Game cancelled');
  await phase(b,'Game cancelled');
  await b.goto(origin+'/battleship.html?room=invalid');
  await b.waitForSelector('#lobby');
  assert.equal(id(b),null);
  await b.locator('#seaNotice').filter({hasText:'Invalid room ID'}).waitFor();
  console.log('PASS SQL: cancel, second invitation, exact inbox target, decline via SSE and invalid URL');

  // Reverse direction: open the exact incoming room from Friends (not the latest lobby room).
  await b.goto(origin+'/friends.html');
  await b.selectOption('#inviteGameSelect','battleship');
  await b.click('#quickGameInviteSubmit:enabled');
  await phase(b,'Invitation sent');
  const incoming=id(b);
  await a.goto(origin+'/friends.html');
  await a.locator('#battleshipInvites a[href="battleship.html?room='+incoming+'"]').click();
  assert.equal(id(a),incoming);
  await click(a,'#accept');
  await Promise.all([phase(a,'Deployment'),phase(b,'Deployment')]);
  await click(a,'#cancel');
  await phase(b,'Game cancelled');
  console.log('PASS 390px: three games, quick and friend-card invite, reversed sender, exact room acceptance and fleet placement');

  // Faults are limited to the new admission request, all other calls hit PGlite.
  const calls=[];
  let fault;
  rpcHooks.set(a.context(),route=>{
    const {name,args}=route.request().postDataJSON();
    if(name==='battleship' && args.p_action==='create') calls.push('legacy');
    if(name!=='game_room' || args.p_action!=='invite') return route.continue();
    calls.push(args.p_request);
    if(fault==='network') return route.abort('failed');
    if(fault) return route.fulfill({json:fault});
    return route.continue();
  });
  for(const failure of ['network',{error:{code:'PGRST301'}},{data:{error:'RATE_LIMITED'}},
      {error:{code:'P0001',message:'INVITE_PENDING'}},{error:{code:'PGRST202'}},
      {error:{code:'42883'}},{error:{code:'INVALID_REQUEST'}}]){
    await lobby(a);
    calls.length=0;
    fault=failure;
    await click(a,'#invite');
    await a.locator('#seaNotice').filter({hasText:/\S/}).waitFor();
    assert.equal(id(a),null);
    assert.ok(!calls.includes('legacy'));
    assert.equal(calls.length,failure==='network'?2:1);
    assert.equal(new Set(calls).size,1,'transport retry must reuse the same request');
  }
  console.log('PASS injected network/auth/business/missing-RPC faults: zero legacy writes');
  await lobby(a);
  calls.length=0;
  fault=null;
  await a.evaluate(async()=>{(await import('/js/community-session.js')).client.roomAdmission='legacy';});
  await click(a,'#invite');
  await phase(a,'Invitation sent');
  assert.deepEqual(calls,['legacy']);
  await click(a,'#cancel');
  await phase(a,'Game cancelled');
  console.log('PASS explicit legacy adapter: direct Battleship create and cancel on local SQL');
  rpcHooks.delete(a.context());
  await lateCancel(a,b,'friends','xo','#xoCreateCodeBtn','#xoCancelCodeBtn','#netPanel:not([hidden]) #netBoard .cell');
  await lateCancel(b,a,'tic-tac-toe','xo','#createRoom','#leaveRoom','#netBoard button:enabled');
  await lateCancel(a,b,'battleship','battleship','#seaCreateCode','#seaCancelCode','#placement');
  console.log('PASS real join beats cancel: Friends, Games and Battleship recover the exact active room');
  await click(a,'#auto');
  await a.waitForSelector('#ready:enabled');
  await a.context().clearCookies();
  await a.evaluate(async()=>{try{await (await import('/js/community-session.js')).request('me');}catch{}});
  await a.waitForURL(origin+'/login');
  assert.equal(await a.evaluate(()=>sessionStorage.getItem('dragos.battleship.draft.v1')),null);
  console.log('PASS expired Preview session: 401 clears fleet at login');
}

// Hold just the outgoing cancel until SQL admits the other player. Both
// responses are from the real Preview. No client status is fabricated.
async function lateCancel(host,guest,page,game,create,cancel,active){
  await host.goto(origin+'/'+page+'.html');
  if(page==='tic-tac-toe'){await host.click('#netMode');await host.click('#onlineMode');}
  await host.click(create);
  await host.waitForSelector(cancel+':enabled');
  const pointer=()=>host.evaluate(g=>JSON.parse(sessionStorage.getItem('dragos.gameRoom.v1.'+g)),game);
  const {roomId}=await pointer();
  const {code}=await rpc(host,'game_room',{p_action:'get',p_game:game,p_room:roomId});
  const isCancel=req=>req.url()===origin+'/api/rpc' && req.postDataJSON().args?.p_action==='cancel';
  let joined;
  const delay=async route=>{
    if(isCancel(route.request())){
      joined=await rpc(guest,'game_room',{p_action:'join',p_room:roomId,p_code:code,p_game:game,p_request:randomUUID()});
    }
    return route.continue();
  };
  rpcHooks.set(host.context(),delay);
  const response=host.waitForResponse(r=>isCancel(r.request()));
  await host.click(cancel);
  assert.equal((await (await response).json()).error.message,'ROUND_CLOSED');
  rpcHooks.delete(host.context());
  assert.equal(joined.roomId,roomId);
  await host.waitForSelector(active);
  const saved=await pointer();
  assert.equal(saved.roomId,roomId);
  if(game==='xo') assert.equal(saved.inviteId,joined.inviteId);
  else assert.equal(id(host),roomId);
}

// Stand-in for the three Firebase browser modules. Shared origin storage models
// two anonymous guests. No Firebase endpoint, credentials, SDK or hosting.
const dbModule=`
  const snapshot=k=>({val:()=>JSON.parse(localStorage.getItem(k))});
  export const getDatabase=()=>({}), ref=(_,k)=>k, get=async k=>snapshot(k);
  export async function set(k,v){
    if(k.endsWith('/o')){ k=k.slice(0,-2);v={...snapshot(k).val(),o:v}; }
    localStorage.setItem(k,JSON.stringify(v));
    window.dispatchEvent(new Event('local-write'));
  }
  export function onValue(k,cb){
    const read=()=>cb(snapshot(k));
    for(const ev of ['storage','local-write']) window.addEventListener(ev,read);
    read();
    return ()=>{for(const ev of ['storage','local-write']) window.removeEventListener(ev,read);};
  }
  export async function runTransaction(k,update){
    const v=update(snapshot(k).val());
    if(v) await set(k,v);
  }`;
async function guests(){
  const context=await browser.newContext({locale:'en-US',serviceWorkers:'block'});
  context.setDefaultTimeout(10000);
  const read=path=>readFile(new URL('../'+path,import.meta.url),'utf8');
  const html=(await read('tic-tac-toe.html')).replace(/<script[^>]*><\/script>|<link[^>]*>/g,'')
    .replace('</body>','<script type="module" src="games/tic-tac-toe-online.js"></script><script type="module" src="js/policy-game-entry.js"></script></body>');
  const scripts=new Map();
  for(const path of ['games/tic-tac-toe-online.js','games/tic-tac-toe-local.js','games/bot-engine.js','js/social-locale.js','js/friend-session.js','js/policy-state.js','js/policy-game-entry.js'])
    scripts.set('/'+path,await read(path));
  scripts.set('/js/community-session.js',anonymousDisabledPolicyClient);
  await context.route('**/*',route=>{
    const {origin:host,pathname}=new URL(route.request().url());
    const js=body=>route.fulfill({contentType:'text/javascript',headers:{'Access-Control-Allow-Origin':'*'},body});
    if(host===origin && pathname==='/tic-tac-toe.html') return route.fulfill({contentType:'text/html',body:html});
    if(host===origin && scripts.has(pathname)) return js(scripts.get(pathname));
    if(host==='https://www.gstatic.com' && pathname.endsWith('/firebase-app.js')) return js('export const initializeApp=()=>({});');
    if(host==='https://www.gstatic.com' && pathname.endsWith('/firebase-auth.js')) return js(`
      export const getAuth=()=>({authStateReady:async()=>{},currentUser:null});
      export async function signInAnonymously(auth){auth.currentUser={uid:crypto.randomUUID()};window.guest=true;}`);
    if(host==='https://www.gstatic.com' && pathname.endsWith('/firebase-database.js')) return js(dbModule);
    errors.push('unexpected guest request');
    return route.abort();
  });
  const [a,b]=await Promise.all([context.newPage(),context.newPage()]);
  for(const p of [a,b]){
    p.on('pageerror',e=>errors.push(e.name));
    await p.goto(origin+'/tic-tac-toe.html');
    await p.locator('main[data-policy-game]').waitFor();
    assert.ok(await p.locator('#policyGameAccess').isHidden());
    await p.click('#netMode');await p.click('#onlineMode');
  }
  await a.click('#createRoom');
  await a.waitForSelector('#leaveRoom');
  const code=(await a.textContent('#netInfo')).match(/[0-9]{6}/)?.[0];
  assert.ok(code);
  await b.fill('#roomInput',code);
  await b.click('#joinRoom');
  await b.waitForSelector('#leaveRoom');
  for(const [p,i] of [[a,0],[b,3],[a,1],[b,4],[a,2]]) await p.locator('#netBoard button').nth(i).click();
  for(const p of [a,b]){
    assert.ok(await p.evaluate(()=>window.guest));
    await p.waitForSelector('#netAgain');
  }
  await b.click('#netAgain');
  await b.waitForSelector('#netBoard button:enabled');
  await a.click('#leaveRoom');
  await a.waitForSelector('#createRoom:enabled');
  console.log('PASS offline SDK double: public X/O two anonymous guests, full game, rematch and leave');
}
try{
  browser=await chromium.launch({headless:true,executablePath:process.argv[3]});
  await admissions();
  await guests();
  assert.deepEqual(errors,[]);
}finally{
  await browser?.close();
  await preview.close();
}
