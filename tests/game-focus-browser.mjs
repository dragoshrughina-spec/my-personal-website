import {createRequire} from 'node:module';import{createServer}from'node:http';import{readFile,mkdir}from'node:fs/promises';import assert from'node:assert/strict';
const root=new URL('../',import.meta.url),[engine='chromium',executablePath]=process.argv.slice(2);
const pw=createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH||'playwright');
const h='<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/css/game-focus.css"><style>body{margin:0;font:16px system-ui}section{border:1px solid;padding:10px}#pad{height:110vh}</style></head><body><header id="head"><a id="outside" href="#game">All games</a></header><main><section id="game" data-game-focus><button id="toggle" type="button" data-game-focus-toggle hidden></button><button id="move">Make move</button><input id="email"><select id="list"><option>Choice</option></select><div id="edit" contenteditable="true">Type</div><div id="pad">Game</div><button id="tail">Last</button></section><aside inert id="already">Untouched</aside></main><script type="module" src="/js/game-focus.js"></script></body></html>';
const s=createServer(async(q,r)=>{const u=q.url.split('?')[0];if(u==='/'){r.setHeader('Content-Type','text/html');return r.end(h);}
 if(['/js/game-focus.js','/css/game-focus.css'].includes(u)){r.setHeader('Content-Type',u.endsWith('.css')?'text/css':'text/javascript');return r.end(await readFile(new URL(u.slice(1),root)));}r.writeHead(404);r.end();});
await new Promise(ok=>s.listen(0,'127.0.0.1',ok));const url='http://127.0.0.1:'+s.address().port;
const browser=await pw[engine].launch({executablePath});const venues=[
 ['desktop-native','desktop',false],['android-fallback','android',true],['iPhone-disabled','iphone',true],['desktop-iPad-disabled','ipad',true]];
const ua={desktop:'Mozilla/5.0 (X11; Linux x86_64) Chrome/142.0 Safari/537.36',android:'Mozilla/5.0 (Linux; Android 15) Chrome/142.0 Mobile Safari/537.36',
 iphone:'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1',ipad:'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15'};
try{for(const [name,kind,mobile] of venues){
 const c=await browser.newContext({userAgent:ua[kind],locale:'ru',isMobile:mobile,hasTouch:mobile,viewport:{width:mobile?390:1000,height:mobile?840:700}});const p=await c.newPage();p.setDefaultTimeout(6500);const errors=[];p.on('pageerror',e=>errors.push(e.message));
 await c.route(x=>x.origin!==url,r=>r.abort());await c.addInitScript(kind=>{
  window.moves=0;window.req=0;window.armed=false;
  if(kind==='ipad'){Object.defineProperty(navigator,'platform',{get:()=>'MacIntel'});Object.defineProperty(navigator,'maxTouchPoints',{get:()=>5});}
  if(kind!=='desktop'){
   Object.defineProperty(Element.prototype,'requestFullscreen',{value:function(){window.req++;return window.armed?new Promise((_,no)=>window.rejectNative=no):Promise.reject(Error('unavailable'));},configurable:true});
   Object.defineProperty(document,'fullscreenEnabled',{value:true,configurable:true});
  }
  document.addEventListener('click',e=>{if(e.target.id==='move')window.moves++;});
 },kind);
 await p.goto(url);await p.evaluate(()=>import('/js/game-focus.js'));const toggle=p.locator('#toggle'),game=p.locator('#game'),move=p.locator('#move');
 if(kind==='iphone'||kind==='ipad'){
  assert.ok(await toggle.isHidden());await move.focus();await p.keyboard.press('f');await p.keyboard.press('Escape');
  assert.equal(await game.getAttribute('data-game-focus-mode'),null);assert.equal(await p.evaluate(()=>req),0);assert.ok(!await p.locator('#head').evaluate(el=>el.inert));console.log('PASS',engine,name,'unchanged/no button/no shortcut');await c.close();continue;
 }
 assert.ok(await toggle.isVisible());await p.locator('#outside').focus();await p.keyboard.press('f');assert.equal(await game.getAttribute('data-game-focus-mode'),null);
 for(const selector of ['#email','#edit','#list']){
  await p.locator(selector).focus();await p.keyboard.press('f');assert.equal(await game.getAttribute('data-game-focus-mode'),null);
 }
 await move.focus();await p.keyboard.press('Control+f');assert.equal(await game.getAttribute('data-game-focus-mode'),null);
 await p.keyboard.press('f');await p.waitForFunction(()=>document.querySelector('#game').hasAttribute('data-game-focus-mode'));
 assert.equal(await toggle.getAttribute('aria-pressed'),'true');assert.equal(await p.evaluate(()=>moves),0);assert.ok(await p.locator('#head').evaluate(el=>el.inert));
 if(kind==='desktop'&&engine==='chromium'){await p.waitForFunction(()=>document.fullscreenElement?.id==='game');assert.equal(await game.getAttribute('data-game-focus-mode'),'native');}
 if(kind==='android'){
  await p.waitForFunction(()=>window.req===1);assert.equal(await game.getAttribute('data-game-focus-mode'),'viewport');
  assert.equal(await p.evaluate(()=>document.activeElement.id),'toggle');await p.keyboard.press('Shift+Tab');assert.equal(await p.evaluate(()=>document.activeElement.id),'tail');await p.keyboard.press('Tab');assert.equal(await p.evaluate(()=>document.activeElement.id),'toggle');
  await p.locator('#email').focus();await p.keyboard.press('Escape');assert.equal(await game.getAttribute('data-game-focus-mode'),'viewport');
  await p.setViewportSize({width:840,height:390});await p.waitForFunction(()=>Math.abs(document.querySelector('#game').getBoundingClientRect().height-innerHeight)<2);
  await game.evaluate(el=>{el.scrollTop=el.scrollHeight;});const vb=await toggle.boundingBox();assert.ok(vb.y>=-1&&vb.y+vb.height<390);
  await p.setViewportSize({width:390,height:840});await game.evaluate(el=>el.scrollTop=0);
  const meta=await p.locator('[name=viewport]').getAttribute('content');assert.equal(meta,'width=device-width,initial-scale=1');
  if(engine==='chromium'){
   const dev=await c.newCDPSession(p);
   await dev.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:130,y:300,id:1},{x:190,y:300,id:2}]});
   for(let i=1;i<=12;i++){await dev.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:130-6*i,y:300,id:1},{x:190+6*i,y:300,id:2}]});await p.waitForTimeout(20);}
   await dev.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});await p.waitForFunction(()=>visualViewport.scale>1.1);
   console.log('PASS Android Chromium emulation: browser pinch 1 → '+await p.evaluate(()=>visualViewport.scale));await dev.send('Emulation.setPageScaleFactor',{pageScaleFactor:1});await dev.detach();
  }
 }
 if(process.env.GAME_FOCUS_SHOTS){await mkdir(process.env.GAME_FOCUS_SHOTS,{recursive:true});await p.screenshot({path:process.env.GAME_FOCUS_SHOTS+'/'+name+'-'+engine+'.png'});}
 // Make a real, single test action. Exiting must neither undo nor duplicate it.
 await move.click();assert.equal(await p.evaluate(()=>moves),1);
 if(kind==='desktop'&&engine==='chromium')await p.evaluate(()=>document.exitFullscreen());else{await move.focus();await p.keyboard.press('Escape');}
 await p.waitForFunction(()=>!document.querySelector('#game').hasAttribute('data-game-focus-mode'));
 assert.equal(await toggle.getAttribute('aria-pressed'),'false');assert.ok(!await p.locator('#head').evaluate(el=>el.inert));assert.ok(await p.locator('#already').evaluate(el=>el.inert));assert.equal(await p.evaluate(()=>document.activeElement.id),'move');
 if(kind==='android'){
  await p.evaluate(()=>window.armed=true);await toggle.click();await toggle.click();await p.evaluate(()=>window.rejectNative(Error('late')));
  assert.equal(await game.getAttribute('data-game-focus-mode'),null);
 }
 assert.equal(await p.evaluate(()=>moves),1);assert.deepEqual(errors,[]);console.log('PASS',engine,name,'move preserved; exit, focus, inset, editor guards');await c.close();
 }}finally{await browser.close();await new Promise(ok=>s.close(ok));}
