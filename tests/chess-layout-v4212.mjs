// Real chess page, local two-player room. Chromium viewport and UA emulation only.
// node tests/chess-layout-v4212.mjs <pglite dist/index.js> <chromium>
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {startPreview} from '../preview/multiplayer.mjs';

const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright');
const preview=await startPreview({engine:process.argv[2],port:0});
const toggle='[data-game-focus-toggle]';
const issues=[];
let browser;
async function open(name,os='desktop'){
  const mobile=os!=='desktop';
  const ctx=await browser.newContext({
    viewport:mobile?{width:390,height:844}:{width:1440,height:900},
    locale:mobile?'ru-RU':'en-US',hasTouch:mobile,isMobile:mobile,serviceWorkers:'block',
    ...(mobile?{userAgent:os==='ios'
      ?'Mozilla/5.0 (iPhone; CPU iPhone OS 18_3 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1'
      :'Mozilla/5.0 (Linux; Android 15) Chrome/143 Mobile Safari/537.36'}:{})
  });
  await ctx.route('**/*',r=>new URL(r.request().url()).origin===preview.origin?r.continue():r.abort());
  // Android CSS fallback even if the host browser supports native fullscreen.
  if(os==='android')await ctx.addInitScript(()=>{
    for(const key of ['fullscreenEnabled','webkitFullscreenEnabled'])Object.defineProperty(document,key,{value:false});
  });
  const p=await ctx.newPage();
  p.on('pageerror',e=>issues.push(e.name));
  p.setDefaultTimeout(8000);
  await p.goto(preview.origin+'/login');
  await p.fill('input[name=code]',preview.invitations[name]);
  await p.click('form button');
  await p.waitForURL('**/friends.html');
  await p.goto(preview.origin+'/chess.html');
  await p.waitForSelector('#chessCreate');
  return p;
}

async function check(p,width,height){
  await p.setViewportSize({width,height});
  await p.waitForFunction(([w,h])=>{
    const r=document.querySelector('#nativeChess').getBoundingClientRect();
    return Math.abs(r.width-w)<1 && Math.abs(r.height-h)<1;
  },[width,height]);
  const layout=await p.evaluate(()=>{
    const root=document.querySelector('#nativeChess');
    const rect=s=>root.querySelector(s).getBoundingClientRect().toJSON();
    return {
      overflow:root.scrollWidth-root.clientWidth,board:rect('#chessBoard'),
      exit:rect('[data-game-focus-toggle]'),turn:rect('#chessGameStatus'),pgn:rect('#chessPgn'),
      clocks:[...root.querySelectorAll('#chessClocks b')].map(e=>({
        text:e.textContent,rect:e.getBoundingClientRect().toJSON(),size:parseFloat(getComputedStyle(e).fontSize)
      })),
      squares:[...root.querySelectorAll('.chess-square')].map(e=>{
        const {width,height,x,y}=e.getBoundingClientRect();
        return Math.abs(width-height)<1 && document.elementFromPoint(x+width/2,y+height/2)?.closest('.chess-square')===e;
      })
    };
  });
  const {board,exit,turn,clocks,squares,pgn}=layout;
  const landscape=width>height;
  assert.ok(layout.overflow<=1,'horizontal overflow');
  assert.ok(Math.abs(board.width-board.height)<1);
  assert.ok(board.width>=Math.min(width,height)*(landscape ? .77 : .85),'board too small: '+board.width);
  assert.equal(squares.length,64);
  assert.ok(squares.every(Boolean),'all 64 centres reachable');
  assert.equal(clocks.length,2);
  for(const c of clocks){
    assert.match(c.text,/^\d+:\d\d$/);
    assert.ok(c.size>=17);
  }
  assert.ok(exit.width>=44 && exit.height>=44);
  for(const r of [board,turn,exit,pgn,...clocks.map(c=>c.rect)]){
    assert.ok(r.width>0 && r.height>0 && r.left>=0 && r.top>=0 && r.right<=width+1 && r.bottom<=height+1,
      'outside '+width+'×'+height+': '+JSON.stringify(r));
  }
  for(const r of [turn,exit,pgn,...clocks.map(c=>c.rect)]){
    assert.ok(landscape?r.left>=board.right:r.bottom<=board.top||r.top>=board.bottom,'board overlap');
  }
  console.log('PASS '+width+'×'+height+' board '+board.width.toFixed(1)+'px, clocks, controls, 64 targets');
}

try{
  browser=await chromium.launch({headless:true,executablePath:process.argv[3]});
  const a=await open('alice'), b=await open('bobby','android');
  await a.locator('#chessCode').press('f');
  assert.equal(await a.locator(toggle).getAttribute('aria-pressed'),'false');
  await a.click('#chessCreate');
  await a.waitForFunction(()=>/\d{6}/.test(document.querySelector('#chessGameStatus').textContent));
  await b.fill('#chessCode',(await a.locator('#chessGameStatus').textContent()).match(/\d{6}/)[0]);
  await b.click('#chessJoin');
  for(const p of [a,b])await p.waitForSelector('#chessClocks .clock-running');
  await a.locator(toggle).press('f');
  await b.locator(toggle).tap();
  for(const p of [a,b])await p.waitForSelector(toggle+'[aria-pressed=true]');
  for(const size of [[1440,900],[1920,1080],[1280,720],[1024,768]])await check(a,...size);
  for(const size of [[390,844],[320,568],[412,915],[844,390],[600,335],[915,412],[360,800]])await check(b,...size);
  await a.click('[data-square=e2]');await a.click('[data-square=e4].move');
  await b.locator('#chessMoves').filter({hasText:'e4'}).waitFor();
  await a.keyboard.press('Escape');await b.locator(toggle).tap();
  for(const p of [a,b]){
    await p.waitForSelector(toggle+'[aria-pressed=false]');
    assert.equal(await p.locator('[data-square=e4] svg').count(),1);
  }
  const ios=await open('carol','ios');
  assert.ok(await ios.locator(toggle).isHidden());
  await ios.locator('[data-square=e2]').press('f');
  assert.equal(await ios.locator('#nativeChess').getAttribute('data-game-focus-mode'),null);
  assert.deepEqual(issues,[]);
  console.log('PASS desktop F/Escape, input exclusion, Android tap/rotate, e4 persisted, iOS hidden (UA emulation)');
}finally{
  await browser?.close();
  await preview.close();
}
