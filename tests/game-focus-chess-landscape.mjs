import {anonymousDisabledPolicyClient} from './fixtures/disabled-policy.mjs';
// Exercises the real chess.html + scripts and styles. Sibling path optional before integration.
// Usage: PLAYWRIGHT_PATH=… node tests/game-focus-chess-landscape.mjs /path/to/chromium [wired checkout]
import assert from 'node:assert/strict';import{readFile,mkdir}from'node:fs/promises';import{resolve}from'node:path';import{fileURLToPath}from'node:url';import{createRequire}from'node:module';
const repo=fileURLToPath(new URL('../',import.meta.url)),htmlRoot=process.argv[3]||repo,origin='http://127.0.0.1:8799';const pw=createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH||'playwright');
const b=await pw.chromium.launch({executablePath:process.argv[2]});
try{const c=await b.newContext({locale:'ru',viewport:{width:844,height:390},isMobile:true,hasTouch:true,userAgent:'Mozilla/5.0 (Linux; Android 15) Mobile Chrome/143'});
 await c.addInitScript(()=>{Object.defineProperty(document,'fullscreenEnabled',{value:false});Object.defineProperty(document,'webkitFullscreenEnabled',{value:false});});
 const p=await c.newPage();p.setDefaultTimeout(5000);
 await c.route('**/*',async r=>{const u=new URL(r.request().url());if(u.origin!==origin)return r.abort();const f=u.pathname.slice(1);
  if(f==='js/community-session.js')return r.fulfill({body:anonymousDisabledPolicyClient,contentType:'text/javascript'});
  // Apart from the synthetic auth seam, only the two focus assets come from this checkout. Page and game code use the wired checkout.
  const source=['js/game-focus.js','css/game-focus.css'].includes(f)?repo:htmlRoot;
  if(f.includes('..')||!/^[-\w./]+\.(?:html|css|m?js|png|ico|json)$/.test(f))return r.fulfill({status:404,body:''});
  try{const body=await readFile(resolve(source,f));await r.fulfill({body,contentType:f.endsWith('.css')?'text/css':f.endsWith('.html')?'text/html':f.endsWith('.js')||f.endsWith('.mjs')?'text/javascript':'application/octet-stream'});}catch{return r.fulfill({status:404,body:''});}});
 await p.goto(origin+'/chess.html');
 await p.locator('[data-square=e2]').tap();await p.locator('[data-square=e4].move').tap();await p.locator('#chessMoves').filter({hasText:'e4'}).waitFor();
 const toggle=p.locator('[data-game-focus-toggle]');await toggle.tap();assert.equal(await p.locator('#nativeChess').getAttribute('data-game-focus-mode'),'viewport');
 for(const [width,height] of [[844,390],[600,335],[915,412]]){
  await p.setViewportSize({width,height});await p.waitForFunction(h=>Math.abs(document.querySelector('#nativeChess').getBoundingClientRect().height-h)<1,height);
  const v=await p.evaluate(()=>{let rect=s=>{const{x,y,width,height,right,bottom}=document.querySelector(s).getBoundingClientRect();return{x,y,width,height,right,bottom};};return{board:rect('#chessBoard'),btn:rect('[data-game-focus-toggle]'),action:rect('#chessPgn'),overflow:document.documentElement.scrollWidth-innerWidth,rows:[...document.querySelectorAll('#chessBoard button')].map(e=>e.getBoundingClientRect().height)};});
  assert.ok(v.board.y>=0&&v.board.bottom<=height+1&&v.board.width>210,'board fits '+JSON.stringify(v.board));
  assert.ok(v.btn.x>=v.board.right-1&&v.btn.bottom<=height,'exit separate from game');
  assert.ok(v.action.x>=v.board.right-1,'PGN and match controls to right');
  assert.ok(Math.abs(v.board.height-v.board.width)<1.1&&Math.max(...v.rows)-Math.min(...v.rows)<1);assert.equal(v.overflow,0);
  console.log('PASS wired chess '+width+'×'+height+': '+v.board.width.toFixed(1)+'px board, all 8 ranks visible, controls and exit alongside.');
 }
 if(process.env.GAME_FOCUS_SHOTS){await mkdir(process.env.GAME_FOCUS_SHOTS,{recursive:true});await p.screenshot({path:process.env.GAME_FOCUS_SHOTS+'/chess-landscape.png'});}
 await toggle.tap();await p.locator('#chessMoves').filter({hasText:'e4'}).waitFor();assert.ok(await p.locator('[data-square=e4] svg').count());await c.close();
}finally{await b.close();}
