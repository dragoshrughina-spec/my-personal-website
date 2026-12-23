import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {startPreview} from '../preview/multiplayer.mjs';
const {chromium,webkit}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH||'playwright');
const root=new URL('../',import.meta.url), guest='http://127.0.0.1:8741';
const browser=await chromium.launch({executablePath:process.argv[3]});
const android='Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
const iphone='Mozilla/5.0 (iPhone; CPU iPhone OS 18_3 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.3 Mobile/15E148 Safari/604.1';
let preview,iosBrowser;const toggle='[data-game-focus-toggle]';
// Auth seam for uncredentialed public page: real renderer / bot / rules, anonymous identity.
// No production auth, Firebase or other external request is ever sent.
const anonymous='export const client={auth:{async getSession(){return{data:{session:null}}},onAuthStateChange(f){queueMicrotask(()=>f("INITIAL_SESSION",null));return{data:{subscription:{unsubscribe(){}}}}}}};';
async function openGuest(ctx,p,file,focusEnabled=true){
 await ctx.route('**/*',async r=>{
  const u=new URL(r.request().url());if(u.origin!==guest)return r.abort();
  let k=u.pathname.slice(1);if(!/^[\w.\-/]+$/.test(k)||k.includes('..'))return r.abort();
  let body;if(k==='js/community-session.js')body=anonymous;
  else try{body=await readFile(new URL(k,root));}catch{return r.fulfill({status:404,body:''});}
  return r.fulfill({body,contentType:/\.html$/.test(k)?'text/html':/\.css$/.test(k)?'text/css':/\.m?js$/.test(k)?'text/javascript':'application/octet-stream'});
 });
 await p.goto(guest+'/'+file+'.html');if(focusEnabled)await p.locator(toggle).waitFor();
}
async function state(p,active){
 await p.waitForFunction(w=>document.querySelector('[data-game-focus-toggle]')?.getAttribute('aria-pressed')===String(w),active);
 if(active){assert.ok(await p.evaluate(()=>{
  const w=document.querySelector('[data-game-focus]'),t=w.querySelector('[data-game-focus-toggle]');const a=w.getBoundingClientRect();
  return w.contains(t)&&a.width>=innerWidth-3&&a.height>=innerHeight-3&&document.elementFromPoint(innerWidth/2,3)?.closest('[data-game-focus]')===w;
 }),'active panel covers viewport and excludes global nav');}
}
async function enter(p,mobile){
 const el=p.locator(toggle);
 if(mobile)await el.tap();else{await el.focus();await p.keyboard.press('f');}
 await state(p,true);
}
async function leave(p,mobile){
 if(mobile)await p.locator(toggle).tap();else await p.keyboard.press('Escape');
 await state(p,false);
}
async function reenter(p){
 await p.locator(toggle).focus();await p.keyboard.press('f');await state(p,true);await p.keyboard.press('f');await state(p,false);
}
const sizes=[[1280,800,false],[320,690,true],[844,390,true]];
try{
 for(const [w,h,mobile] of sizes){
  for(const game of ['tic-tac-toe','chess','battleship']){
   const ctx=await browser.newContext({viewport:{width:w,height:h},isMobile:mobile,hasTouch:mobile,...(mobile?{userAgent:android}:{}),locale:'en-US',serviceWorkers:'block'});
   try{
    const page=await ctx.newPage();page.setDefaultTimeout(7500);await openGuest(ctx,page,game);
    assert.equal(await page.locator('[data-game-focus]').count(),1);assert.equal(await page.locator('[data-game-focus] > '+toggle).count(),1);
    if(game==='tic-tac-toe'){await page.locator('#botFirst').selectOption('player');await page.locator('#board button').first().waitFor();}
    if(game==='chess'){await page.locator('[data-square=e2]').waitFor();}
    if(game==='battleship'){await page.locator('#login').waitFor();assert.ok(await page.locator('#bot').isHidden());}
    await page.evaluate(()=>{window.focusPageProbe={};window.originalFocusPanel=document.querySelector('[data-game-focus]');});
    await enter(page,mobile);
    if(game==='tic-tac-toe'){
     await page.locator('#board button').nth(0).click();await page.waitForFunction(()=>document.querySelectorAll('#board :is(.x,.o)').length===2);
     await leave(page,mobile);assert.equal(await page.locator('#board :is(.x,.o)').count(),2);
    }else if(game==='chess'){
     await page.locator('[data-square=e2]').click();await page.locator('[data-square=e4]').click();
     await page.waitForFunction(()=>document.querySelector('#chessMoves')?.textContent.includes('e4'));
     await leave(page,mobile);assert.ok((await page.locator('#chessMoves').innerText()).includes('e4'));assert.ok(await page.locator('[data-square=e4] svg').count());
    }else{assert.ok(await page.locator('#login').isVisible());await leave(page,mobile);}
    await reenter(page);assert.ok(await page.evaluate(()=>window.focusPageProbe&&window.originalFocusPanel===document.querySelector('[data-game-focus]')));
    console.log('PASS guest '+game+' '+w+'x'+h+': focus, exit, repeated F, same page and game state');
   }finally{await ctx.close();}
  }
 }
 // The owner explicitly excludes iOS: no switch, no F shortcut, ordinary gameplay unchanged.
 iosBrowser=process.argv[4]?await webkit.launch({executablePath:process.argv[4]}):null;
 for(const game of ['tic-tac-toe','chess','battleship']){
  const ctx=await (iosBrowser||browser).newContext({userAgent:iphone,isMobile:true,hasTouch:true,viewport:{width:390,height:844},locale:'en-US'});
  try{
   const p=await ctx.newPage();await openGuest(ctx,p,game,false);
   if(game==='chess')await p.locator('[data-square=e2]').waitFor();
   if(game==='tic-tac-toe')await p.locator('#board button').first().waitFor();
   if(game==='battleship')await p.locator('#login').waitFor();
   assert.ok(await p.locator(toggle).isHidden());await p.keyboard.press('f');await state(p,false);
   if(game==='chess'){await p.locator('[data-square=e2]').tap();await p.locator('[data-square=e4]').tap();assert.ok((await p.locator('#chessMoves').innerText()).includes('e4'));}
   if(game==='tic-tac-toe'){await p.locator('#botFirst').selectOption('player');await p.locator('#board button').first().tap();await p.waitForFunction(()=>document.querySelectorAll('#board :is(.x,.o)').length===2);}
   console.log('PASS iPhone '+(iosBrowser?'WebKit':'UA emulation')+' '+game+': no switch or F action, ordinary page unchanged');
  }finally{await ctx.close();}
 }
 // Battleship bot is server-backed and requires a confirmed account; use only disposable local identities.
 preview=await startPreview({engine:process.argv[2],port:0});
 for(const [i,[w,h,mobile]] of sizes.entries()){
  const ctx=await browser.newContext({viewport:{width:w,height:h},isMobile:mobile,hasTouch:mobile,...(mobile?{userAgent:android}:{}),locale:'en-US',serviceWorkers:'block'});
  try{
   const p=await ctx.newPage();p.setDefaultTimeout(9500);
   await ctx.route('**/*',r=>new URL(r.request().url()).origin===preview.origin?r.continue():r.abort());
   await p.goto(preview.origin);await p.fill('input[name=code]',preview.invitations[['alice','bobby','carol'][i]]);await p.click('form button');
   await p.locator('#friendsGlobalBanner').waitFor();await p.goto(preview.origin+'/battleship.html');await p.locator('#bot').click();
   await p.locator('#auto').click();await p.waitForSelector('#ready:enabled');await p.locator('#ready').click();await p.waitForSelector('#target .square:enabled');
   await enter(p,mobile);await p.locator('#target [data-cell="0"]').click();await p.waitForSelector('#target :is(.miss,.hit,.sunk)');
   await leave(p,mobile);assert.ok(await p.locator('#target [data-cell="0"]:is(.miss,.hit,.sunk)').count());assert.equal(await p.locator('#own .square:is(.ship,.hit,.sunk)').count(),20);
   await reenter(p);assert.ok(await p.locator('#target [data-cell="0"]:is(.miss,.hit,.sunk)').count());
   console.log('PASS real local Battleship bot '+w+'x'+h+': shot + fleet preserved after focus/exit');
  }finally{await ctx.close();}
 }
}finally{await browser.close();await iosBrowser?.close();await preview?.close();}
