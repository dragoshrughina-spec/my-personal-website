import {anonymousDisabledPolicyClient} from './fixtures/disabled-policy.mjs';
import assert from 'node:assert/strict';import {readFile,mkdir} from 'node:fs/promises';import {resolve} from 'node:path';import {createRequire} from 'node:module';
const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH||'playwright');
const [bin,target,shots]=process.argv.slice(2),root=resolve(target||'.'),origin='http://127.0.0.1:8799';
const browser=await chromium.launch({executablePath:bin,headless:true});
try{for(const [width,locale] of [[320,'ru'],[390,'en'],[1280,'ru']]){
 const mobile=width<500,c=await browser.newContext({locale,isMobile:mobile,hasTouch:mobile,viewport:{width,height:844},serviceWorkers:'block',
   userAgent:mobile?'Mozilla/5.0 (Linux; Android 15) Mobile Chrome/141':'Mozilla/5.0 (X11; Linux x86_64) Chrome/141'});const p=await c.newPage();p.setDefaultTimeout(5000);
 const errors=[];p.on('pageerror',e=>errors.push(e.message));
 await c.route('**/*',async r=>{const u=new URL(r.request().url()),f=u.pathname.slice(1);if(u.origin!==origin)return r.abort();
  if(!target&&['js/site-settings.js','js/account-indicator.js'].includes(f))return r.fulfill({contentType:'text/javascript',body:''});
  if(!target&&f==='js/community-session.js')return r.fulfill({contentType:'text/javascript',body:anonymousDisabledPolicyClient});
  if(!f||f.includes('..')||!/^[\w./-]+$/.test(f))return r.abort();
  try{const body=await readFile(resolve(root,f));return r.fulfill({contentType:f.endsWith('.css')?'text/css':f.endsWith('.html')?'text/html':f.endsWith('.js')?'text/javascript':'application/octet-stream',body});}catch{return r.fulfill({status:404,body:''});}});
 const get=x=>p.locator('#'+x),net=get('netMode'),child=get('localMode'),online=get('onlineMode'),solo=get('soloMode');
 await p.goto(origin+'/games.html#game');await net.focus();await p.keyboard.press('Enter');
 assert.equal(await net.getAttribute('aria-expanded'),'true');assert.equal(await solo.getAttribute('aria-pressed'),'false');assert.ok(await get('netPanel').isHidden());assert.ok(await get('localPanel').isHidden());
 await p.keyboard.press('Tab');assert.equal(await p.evaluate(()=>document.activeElement.id),'localMode');await p.keyboard.press('Space');assert.equal(await child.getAttribute('aria-pressed'),'true');
 await p.locator('#localBoard button').nth(4).click();assert.equal(await p.locator('#localBoard button:disabled').count(),1);
 const v=await p.evaluate(()=>{
  const get=id=>document.getElementById(id),box=x=>{const r=x.getBoundingClientRect(),s=getComputedStyle(x);return{x:r.x,y:r.y,w:r.width,h:r.height,right:r.right,bottom:r.bottom,font:parseFloat(s.fontSize),shadow:s.boxShadow,bg:s.backgroundColor};};
  const parents=['soloMode','netMode'].map(i=>box(get(i))),children=['localMode','onlineMode'].map(i=>box(get(i)));
  return{parents,children,group:get('friendModes').querySelector('[role="group"]').getAttribute('aria-labelledby'),caption:get('xoFriendFormat').innerText,noOverflow:document.documentElement.scrollWidth<=innerWidth,
    checked:getComputedStyle(get('localMode'),'::before').content!=='none',visiblePanel:get('localPanel').hidden===false};
 });
 assert.ok(v.visiblePanel&&v.noOverflow&&v.checked);assert.equal(v.group,'xoFriendFormat');assert.equal(v.caption,locale==='ru'?'Где играем?':'Where will you play?');
 assert.ok(v.parents.every(x=>x.h>=48));assert.ok(v.children.every(x=>x.w>=44&&x.h>=44&&x.font<v.parents[0].font&&x.y>Math.max(...v.parents.map(y=>y.bottom))&&x.x>v.parents[1].x+10&&x.right<=width));
 assert.ok(v.children.every(x=>x.bg!==v.parents[0].bg));assert.equal(v.children[1].shadow,'none');
 if(shots){await mkdir(shots,{recursive:true});const tree=p.locator('.xo-mode-switch');await tree.evaluate(el=>el.scrollIntoView({block:'center',behavior:'instant'}));await tree.screenshot({path:shots+'/'+width+'-'+locale+'.png'});}
 await net.click();assert.equal(await net.getAttribute('aria-expanded'),'false');assert.ok(await child.isHidden());assert.ok(await get('localPanel').isVisible());assert.equal(await p.locator('#localBoard button:disabled').count(),1);
 await net.click();assert.equal(await child.getAttribute('aria-pressed'),'true');await online.focus();await p.keyboard.press('Enter');assert.ok(await get('netPanel').isVisible());assert.equal(await online.getAttribute('aria-pressed'),'true');
 await net.click();await net.click();assert.ok(await get('netPanel').isVisible());if(target)assert.ok(await get('createRoom').isDisabled());
 await child.click();assert.equal(await p.locator('#localBoard button:disabled').count(),1);
 const fs=p.locator('#game > [data-game-focus-toggle]');await fs.click();await p.waitForFunction(()=>document.querySelector('#game').dataset.gameFocusMode);
 await net.click();await net.click();assert.ok(await get('localPanel').isVisible());await fs.click();await p.waitForFunction(()=>!document.querySelector('#game').dataset.gameFocusMode);
 await solo.click();assert.equal(await solo.getAttribute('aria-pressed'),'true');assert.ok(await child.isHidden());assert.ok(await get('soloPanel').isVisible());
 assert.deepEqual(errors,[]);console.log('PASS',width,locale,'44px children; keyboard, physical indent/drop, local mark, fold/unfold, online panel and fullscreen preserved');await c.close();
}}finally{await browser.close();}
