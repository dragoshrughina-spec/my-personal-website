// node tests/battleship-browser.mjs ABSOLUTE_PGLITE_PATH CHROMIUM_EXECUTABLE
// The real games page, three isolated browser profiles, local auth, real SQL and
// a private revision stream. No RPC mocks or external network access.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {startPreview} from '../preview/multiplayer.mjs';
const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright');
const preview=await startPreview({engine:process.argv[2],port:0});
const {origin,invitations}=preview;
let browser;
const problems=[];
const active=[];
const idle=p=>p.locator('#battleshipGame:not([aria-busy=true])').waitFor();
async function fit(page) {
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth &&
    [...document.querySelectorAll('#battleshipGame :is(button,.sea-grid,select,svg)')].every(el=>{
      const r=el.getBoundingClientRect();
      return !r.width || r.left>=0 && r.right<=innerWidth;
    })));
}
async function screenshot(page,name) {
  if(process.env.BATTLESHIP_SCREENSHOTS)
    await page.screenshot({path:process.env.BATTLESHIP_SCREENSHOTS+'/'+name+'.png',fullPage:true});
}
async function login(user,width,locale) {
  const context=await browser.newContext({locale,viewport:{width,height:844},
    isMobile:width<600,hasTouch:width<600,serviceWorkers:'block'});
  context.setDefaultTimeout(8500);
  await context.route('**/*',route=>{
    if(new URL(route.request().url()).origin===origin) return route.continue();
    problems.push('Unexpected external request');
    return route.abort();
  });
  const page=await context.newPage();
  active.push(page);
  page.on('pageerror',error=>problems.push(error.message));
  page.on('response',r=>{if(r.status()>=400) problems.push(r.status()+' '+new URL(r.url()).pathname);});
  await page.goto(origin);
  await page.fill('input[name=code]',invitations[user]);
  await page.click('form button');
  await page.locator('#friendsGlobalBanner').filter({hasText:'Раздел друзей готов'}).waitFor();
  return page;
}
async function enter(page) {
  await page.click('nav a[href="games.html"]');
  await page.click('.game-card a[href="battleship.html"]');
  await page.waitForSelector('#lobby');
  await fit(page);
}
const rpc=(page,args)=>page.evaluate(async args=>{
  const {client}=await import('./js/community-session.js');
  return client.rpc('battleship',args);
},args);
const roomId=p=>new URL(p.url()).searchParams.get('room');
const snapshot=async p=>(await rpc(p,{p_action:'snapshot',p_room:roomId(p)})).data;
const square=(board,i)=>'#'+board+' [data-cell="'+i+'"]';
const selected=(page,selector,text)=>page.locator(selector).filter({hasText:text}).first().waitFor();
async function click(page,selector) {
  await idle(page);
  await page.click(selector);
  await idle(page);
}
try {
  browser=await chromium.launch({headless:true,executablePath:process.argv[3]});
  const a=await login('alice',1280,'ru-RU');
  const b=await login('bobby',390,'en-US');
  const c=await login('carol',320,'ru-RU');
  await a.fill('#userSearchInput','@bobby');
  await a.click('#userSearchSubmit');
  await a.locator('#userSearchResults button').filter({hasText:'Добавить'}).first().click();
  await selected(a,'#outgoingRequestsList','@bobby');
  await b.reload();
  await b.locator('#incomingRequestsList button').filter({hasText:'Принять'}).first().click();
  await selected(b,'#friendsList','@alice');
  for(const page of active) await enter(page);
  await screenshot(a,'lobby');
  assert.equal(await b.textContent('main h1'),'Battleship');
  assert.match(await a.textContent('#peer'),/@bobby/);
  await click(a,'#invite');
  await selected(a,'#phase','Приглашение отправлено');
  const id=roomId(a);
  assert.ok(id);
  assert.equal((await rpc(c,{p_action:'snapshot',p_room:id})).error.message,'NOT_FOUND');
  assert.deepEqual((await rpc(c,{p_action:'list'})).data,[]);
  await b.click('nav a[href="friends.html"]');
  await b.click('#friendAlerts');
  await b.locator('#friendInboxList button').filter({hasText:'Game invitation'}).first().click();
  await b.click('#battleshipInvites a');
  await b.waitForSelector('#lobby');
  await click(b,'#refresh');
  await click(b,'#rooms button');
  await click(b,'#accept');
  await a.waitForSelector('#placement');
  await selected(a,'#connection','На связи');
  await selected(b,'#connection','Live');
  assert.equal(roomId(b),id);
  await fit(a);await fit(b);
  await screenshot(b,'placement');
  // Rotate, move and remove an existing ship, then enter all ten by hand.
  await click(a,square('own',0));
  await click(a,square('own',0));
  await click(a,square('own',1));
  assert.ok(await a.locator(square('own',4)+'.ship').count());
  await click(a,square('own',1));
  await click(a,square('own',0));
  await click(a,square('own',0));
  await click(a,'#rotate');
  assert.equal(await a.locator('#own .selected').count(),4);
  assert.ok(await a.locator(square('own',30)+'.ship').count());
  await click(a,square('own',4));
  assert.ok(await a.locator(square('own',34)+'.ship').count());
  await click(a,square('own',4));
  await click(a,'#remove');
  assert.equal(await a.locator('#own .ship').count(),0);
  await click(a,square('own',0));
  await click(a,square('own',14));
  await selected(a,'#seaNotice','зазор');
  assert.equal(await a.locator('#own .ship').count(),4);
  for(const cell of [5,20,24,27,40,43,45,47,49]) await click(a,square('own',cell));
  assert.equal(await a.locator('#own .ship').count(),20);
  await click(a,'#ready');
  await selected(b,'#phase','Opponent ready');
  assert.deepEqual((await snapshot(b)).fleet,[]);
  assert.equal(await b.locator('#target .ship').count(),0);
  await click(b,'#auto');
  assert.equal(await b.locator('#own .ship').count(),20);
  await click(b,'#ready');
  await a.waitForSelector('#target');
  await b.waitForSelector('#target');
  await screenshot(a,'game');
  await screenshot(b,'game-mobile');
  assert.equal(await a.locator('#target .square').count(),100);
  assert.equal(await b.locator('#target .square').count(),100);
  await fit(b);
  const before=await snapshot(a);
  const [first,second]=before.turn===1?[a,b]:[b,a];
  // Test chooses a known miss from the other player's own account only.
  const occupied=await second.locator('#own .ship').evaluateAll(list=>list.map(x=>Number(x.dataset.cell)));
  const miss=Array.from({length:100},(_,i)=>i).find(i=>!occupied.includes(i));
  await click(first,square('target',miss));
  await second.waitForSelector(square('own',miss)+'.miss');
  await second.reload();
  await second.waitForSelector(square('own',miss)+'.miss');
  assert.equal(roomId(second),id);
  assert.equal(await second.locator('#target .ship').count(),0);
  const hits=await first.locator('#own .ship').evaluateAll(list=>list.map(x=>Number(x.dataset.cell)));
  await click(second,square('target',hits[0]));
  await first.waitForSelector('#own :is(.hit,.sunk)');
  assert.ok(await second.locator(square('target',hits[0])).isDisabled());
  await second.locator(square('target',hits[0])).dispatchEvent('click');
  assert.equal((await snapshot(second)).shots.length,2);
  // Disconnect one player. A fresh authorized snapshot must recover a missed move.
  await first.context().setOffline(true);
  await selected(first,'#seaNotice',/Связь прервалась|Connection lost/);
  await click(second,square('target',hits[1]));
  await first.context().setOffline(false);
  await first.waitForSelector(square('own',hits[1])+':is(.hit,.sunk)');
  for(const cell of hits.slice(2)) await click(second,square('target',cell));
  for(const page of [first,second]) {
    await page.waitForSelector('#rematch');
    assert.equal(await page.locator('#target .ship').count(),0);
    await fit(page);
  }
  assert.equal((await snapshot(second)).winner,before.turn===1?2:1);
  assert.equal((await rpc(second,{p_action:'stats'})).data.wins,1);
  await click(second,'#rematch');
  assert.notEqual(roomId(second),id);
  await click(first,'#leave');
  await click(first,'#rooms button');
  await click(first,'#accept');
  await second.waitForSelector('#placement');
  assert.equal(await second.locator('#own .ship').count(),0);
  assert.deepEqual((await snapshot(first)).shots,[]);
  await click(first,'#cancel');
  await selected(second,'#phase',/Игра отменена|Game cancelled/);
  console.log('PASS game center → Friends invite → manual/auto → SSE turns → reload/offline → win → fresh rematch');
  await click(c,'#bot');
  await c.waitForSelector('#placement');
  await fit(c);
  await c.focus(square('own',0));
  await c.keyboard.press('ArrowRight');
  await c.keyboard.press('Enter');
  assert.equal(await c.locator(square('own',1)+'.ship').count(),1);
  await c.tap('#auto');
  await c.waitForSelector('#ready:enabled');
  await c.tap('#ready');
  await c.waitForSelector('#target');
  await c.tap(square('target',0));
  await c.waitForSelector('#target :is(.miss,.hit,.sunk)');
  await fit(c);
  await screenshot(c,'small');
  await c.reload();
  await c.waitForSelector('#target :is(.miss,.hit,.sunk)');
  c.once('dialog',dialog=>dialog.accept());
  await click(c,'#resign');
  await selected(c,'#phase','Победа соперника');
  await click(c,'#leave');
  await selected(c,'#stats','Поражения 1');
  assert.deepEqual(problems,[]);
  console.log('PASS server bot, mobile touch + keyboard, 320/390/1280 widths, RU/EN, recovery, resignation and personal stats');
} catch(error) {
  for(const page of active) if(!page.isClosed()) console.error(new URL(page.url()).pathname,
    await page.locator('#seaNotice,#phase,#connection').allTextContents());
  console.error(problems);
  throw error;
} finally {
  await browser?.close();
  await preview.close();
}
