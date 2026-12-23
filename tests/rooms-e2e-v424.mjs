// Real Chromium, loopback Preview and real admission RPCs. No response stubs.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {randomUUID} from 'node:crypto';
import {startPreview} from '../preview/multiplayer.mjs';

const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright');
let expire;
const preview=await startPreview({engine:process.argv[2],port:0,async prepareFixture(db){
  // Select only leading-zero samples from the actual SQL generator on this
  // disposable DB. No fixed digits, bypassed admission checks or host timers.
  await db.exec(`
    alter function private_community.room_digits() rename to sample_digits;
    create function private_community.room_digits() returns text
    language plpgsql security invoker set search_path='' as $$
    declare digits text;
    begin
      loop
        digits:=private_community.sample_digits();
        exit when left(digits,1)='0';
      end loop;
      return digits;
    end $$;
    revoke all on function private_community.room_digits() from public,anon,authenticated,service_role;
  `);
  expire=id=>db.query("update private_community.room_codes set expires_at=clock_timestamp()-interval '1 second' where id=$1",[id]);
}});
const {origin,invitations}=preview;
const errors=[];
let browser;
async function login(user,width,locale,page){
  if(!page){
    const ctx=await browser.newContext({locale,viewport:{width,height:860},hasTouch:width<600,isMobile:width<600,serviceWorkers:'block'});
    ctx.setDefaultTimeout(15000);
    await ctx.route('**/*',route=>{
      if(new URL(route.request().url()).origin===origin) return route.continue();
      errors.push('external request');
      return route.abort();
    });
    page=await ctx.newPage();
    page.on('pageerror',e=>errors.push(e.name));
  }
  await page.goto(origin);
  await page.fill('[name=code]',invitations[user]);
  await page.click('form button');
  await page.waitForURL(origin+'/friends.html');
  await page.waitForSelector('#xoCreateCodeBtn:enabled');
  return page;
}
const rpc=(page,name,args)=>page.evaluate(async ([name,args])=>{
  const {client}=await import('/js/community-session.js');
  return client.rpc(name,args);
},[name,args]);
const get=async(p,game,id)=>(await rpc(p,'game_room',{p_action:'get',p_game:game,p_room:id})).data;
const saved=(p,game)=>p.evaluate(g=>JSON.parse(sessionStorage.getItem('dragos.gameRoom.v1.'+g)),game);
const see=(p,s,re)=>p.locator(s).filter({hasText:re}).waitFor();
const view=async(p,id)=>(await rpc(p,'battleship',{p_action:'snapshot',p_room:id})).data;
const waitSea=p=>p.waitForSelector('#battleshipGame:not([aria-busy=true])');
const clickSea=async(p,selector)=>{await waitSea(p);await p.click(selector);await waitSea(p);};
const room=p=>new URL(p.url()).searchParams.get('room');
const fits=async p=>assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'viewport overflow');
const goSea=async p=>{await p.goto(origin+'/battleship.html');await p.waitForSelector('#seaCreateCode:enabled');};
try{
  browser=await chromium.launch({headless:true,executablePath:process.argv[3]});
  const [a,b]=await Promise.all([login('alice',1280,'ru-RU'),login('bobby',320,'en-US')]);
  await a.click('#xoCreateCodeBtn');
  await a.waitForSelector('#xoCodeWait');
  const expiring=(await saved(a,'xo')).roomId;
  const stale=(await get(a,'xo',expiring)).code;
  await expire(expiring);
  await b.fill('#xoJoinCodeInput',stale);
  await b.click('#xoJoinCodeBtn');
  await see(b,'#xoCodeStatus','Code unavailable');
  await a.waitForSelector('#xoCodeWait',{state:'hidden'});
  assert.equal((await get(a,'xo',expiring)).status,'expired');
  console.log('PASS expired X/O code rejected on submit and host poll');

  for(const p of [a,b]){
    await p.goto(origin+'/tic-tac-toe.html');
    await p.waitForSelector('#netBoard .cell',{state:'attached'});
    await p.click('#netMode');await p.click('#onlineMode');
    assert.ok(await p.locator('#netJoinConfirm').isHidden());
    await fits(p);
  }
  await a.click('#createRoom');
  await a.waitForSelector('#copyRoomLink');
  const xo=(await saved(a,'xo')).roomId;
  const digits=(await get(a,'xo',xo)).code;
  assert.ok(/^0[0-9]{5}$/.test(digits));
  await b.fill('#roomInput',digits);
  await b.click('#joinRoom');
  await a.waitForSelector('#netBoard button:enabled');
  assert.equal((await saved(b,'xo')).roomId,xo);
  await a.click('#netBoard button:first-child');
  await b.reload();
  await b.waitForSelector('#netBoard button.x');
  await a.context().setOffline(true);
  await b.locator('#netBoard button').nth(3).click();
  await b.waitForSelector('#netBoard button.o');
  await a.context().setOffline(false);
  await a.waitForSelector('#netBoard button.o');
  for(const [p,i] of [[a,1],[b,4],[a,2]]) await p.locator('#netBoard button').nth(i).click();
  await see(a,'#netStatus','Ты победил');
  await see(b,'#netStatus','Opponent won');
  assert.equal((await get(a,'xo',xo)).status,'finished');
  await b.click('#netAgain');
  await b.waitForSelector('#copyRoomLink');
  const next=(await saved(b,'xo')).roomId;
  assert.notEqual(next,xo);
  const nextCode=(await get(b,'xo',next)).code;
  await a.goto(origin+'/tic-tac-toe.html#join=xo.'+next+'.'+nextCode);
  await a.waitForSelector('#netJoinConfirmBtn');
  assert.equal(new URL(a.url()).hash,'');
  assert.equal((await get(b,'xo',next)).status,'waiting');
  await a.click('#netJoinCancelBtn');
  await a.waitForSelector('#netJoinConfirm',{state:'hidden'});
  await b.click('#leaveRoom');
  await b.waitForSelector('#createRoom:enabled');
  await b.waitForFunction(()=>!sessionStorage.getItem('dragos.gameRoom.v1.xo'));
  assert.equal((await get(b,'xo',next)).status,'cancelled');
  await b.click('#createRoom');
  await b.waitForSelector('#copyRoomLink');
  const linked=(await saved(b,'xo')).roomId;
  // Exercise the actual generated URL, with clipboard access denied.
  await b.evaluate(()=>Object.defineProperty(navigator,'clipboard',{value:null}));
  let link;
  b.once('dialog',async dialog=>{link=dialog.defaultValue();await dialog.dismiss();});
  await b.click('#copyRoomLink');
  assert.ok(link?.startsWith(origin+'/tic-tac-toe.html#join=xo.'+linked+'.0'));
  await a.goto(link);
  await a.waitForSelector('#netJoinConfirmBtn');
  assert.equal(new URL(a.url()).hash,'');
  assert.equal((await get(b,'xo',linked)).status,'waiting');
  await a.click('#netJoinConfirmBtn');
  await a.waitForSelector('#leaveRoom');
  assert.equal((await saved(a,'xo')).roomId,linked);
  assert.equal((await get(b,'xo',linked)).status,'playing');
  console.log('PASS X/O Games leading zero, F5, offline recovery, five moves, new room, link confirmation and cancel');

  await Promise.all([goSea(a),goSea(b)]);
  await clickSea(a,'#seaCreateCode');
  await a.waitForSelector('#seaCodeWait');
  const id=(await saved(a,'battleship')).roomId;
  const sea=(await get(a,'battleship',id)).code;
  assert.ok(/^0[0-9]{5}$/.test(sea));
  await b.fill('#seaJoinCodeInput',sea);
  await b.click('#seaJoinCodeBtn');
  for(const p of [a,b]){
    await p.waitForSelector('#placement');
    assert.equal(room(p),id);
    await clickSea(p,'#auto');
    await p.waitForSelector('#ready:enabled');
    await clickSea(p,'#ready');
  }
  for(const p of [a,b]){
    await p.waitForSelector('#target');
    await fits(p);
    assert.equal(await p.locator('#target .ship').count(),0);
  }
  const [shooter,opponent]=(await view(a,id)).turn===1?[a,b]:[b,a];
  // Only the opponent's own authorized DOM identifies its twenty decks.
  const cells=await opponent.locator('#own .ship').evaluateAll(list=>list.map(el=>Number(el.dataset.cell)));
  assert.equal(cells.length,20);
  for(const i of cells) await clickSea(shooter,'#target [data-cell="'+i+'"]');
  for(const p of [a,b]){
    await p.waitForSelector('#newCodeRoom');
    assert.equal((await view(p,id)).shots.length,20);
    assert.equal((await get(p,'battleship',id)).status,'finished');
    assert.deepEqual((await rpc(p,'friends_mvp',{operation:'friends'})).data,[]);
  }
  await b.reload();
  await b.waitForSelector('#newCodeRoom');
  await clickSea(b,'#newCodeRoom');
  await b.waitForSelector('#seaCodeWait');
  const again=(await saved(b,'battleship')).roomId;
  assert.notEqual(again,id);
  await clickSea(b,'#seaCancelCode');
  assert.equal((await get(b,'battleship',again)).status,'cancelled');
  console.log('PASS Battleship manual leading zero, all 20 hits, no auto-friendship, terminal reload, new code and cancel');

  await clickSea(b,'#bot');
  await b.waitForSelector('#placement');
  await clickSea(b,'#auto');
  await b.waitForSelector('#ready:enabled');
  assert.ok(await b.evaluate(()=>!!sessionStorage.getItem('dragos.battleship.draft.v1')));
  const previous=room(b);
  await b.locator('[data-demo-banner] button').filter({hasText:'Sign out'}).click();
  await b.waitForURL(origin+'/login');
  const checkClean=async()=>assert.deepEqual(await b.evaluate(()=>Object.keys(sessionStorage)
    .filter(k=>/^dragos\.(battleship|gameRoom|friendRoom)\./.test(k))),[]);
  await checkClean();
  await login('carol',null,null,b);
  await checkClean();
  await goSea(b);
  assert.equal(room(b),null);
  assert.equal(await b.evaluate(()=>sessionStorage.getItem('dragos.battleship.draft.v1')),null);
  assert.equal(await saved(b,'battleship'),null);
  assert.equal((await rpc(b,'battleship',{p_action:'snapshot',p_room:previous})).error.message,'NOT_FOUND');
  for(let i=0;i<10;i++){
    const result=await rpc(b,'game_room',{p_action:'join',p_game:'xo',p_code:digits,p_request:randomUUID()});
    assert.equal(result.data.error,'CODE_UNAVAILABLE');
  }
  await b.fill('#seaJoinCodeInput',sea);
  await b.click('#seaJoinCodeBtn');
  await see(b,'#seaCodeStatus',/Too many|limit/i);
  console.log('PASS same-tab account switch, draft isolation, stranger denied and shared attempt limit');
  assert.deepEqual(errors,[]);
}finally{
  await browser?.close();
  await preview.close();
}
