// node tests/chess-drag-v4212.mjs <pglite dist/index.js> <chromium> [offline demo origin]
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {startPreview} from '../preview/multiplayer.mjs';
const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH||'playwright');
const [engine,executablePath,demo]=process.argv.slice(2);
if(demo)assert.match(demo,/^http:\/\/127\.0\.0\.1:\d+$/);
const server=demo?null:await startPreview({engine,port:0});
const origin=demo||server.origin;
const errors=[];
let browser;
async function open(user,mobile=false){
  const ctx=await browser.newContext({
    locale:mobile?'ru-RU':'en-US',serviceWorkers:'block',isMobile:mobile,hasTouch:mobile,
    viewport:mobile?{width:390,height:844}:{width:1366,height:864}
  });
  await ctx.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
  const p=await ctx.newPage();
  p.setDefaultTimeout(6000);
  p.on('pageerror',e=>errors.push(e.name));
  if(server){
    await p.goto(origin+'/login');
    await p.fill('input',server.invitations[user]);
    await p.click('button');
    await p.waitForURL('**/friends.html');
  }
  await p.goto(origin+'/games.html');
  await p.locator('.game-card a[href="chess.html"]').click();
  await p.waitForSelector('#chessBoard .board-piece');
  if(server)await p.waitForSelector('#chessCreate');
  return p;
}
const square=(p,s)=>p.locator('[data-square="'+s+'"]');
const moves=p=>p.textContent('#chessMoves');
async function center(p,s){
  const {x,y,width,height}=await square(p,s).boundingBox();
  return [x+width/2,y+height/2];
}
async function position(p){
  await p.locator('#chessBoard').evaluate(el=>el.scrollIntoView({block:'center',behavior:'instant'}));
}
async function drag(p,from,to,check=false){
  await position(p);
  const start=await center(p,from),end=to?await center(p,to):[2,2];
  await p.mouse.move(...start);await p.mouse.down();await p.mouse.move(...end,{steps:5});
  if(check){
    assert.ok(await square(p,to).evaluate(el=>el.matches('.move.drop-target')));
    const rect=await square(p,from).locator('svg').boundingBox();
    assert.ok(Math.abs(rect.x+rect.width/2-end[0])<2 && Math.abs(rect.y+rect.height/2-end[1])<2);
  }
  await p.mouse.up();
  assert.equal(await p.locator('.drag-source,.drop-target').count(),0);
}
async function touch(p,from,to,cancel=false){
  await position(p);
  const cdp=await p.context().newCDPSession(p);
  try{
    const [x,y]=await center(p,from),[x2,y2]=await center(p,to);
    const fire=(type,points)=>cdp.send('Input.dispatchTouchEvent',{type,touchPoints:points});
    await fire('touchStart',[{x,y}]);
    await fire('touchMove',[{x:x2,y:y2}]);
    await square(p,to).evaluate(el=>{if(!el.matches('.move.drop-target'))throw Error('missing touch target');});
    await fire(cancel?'touchCancel':'touchEnd',[]);
    await p.waitForSelector('.drag-source',{state:'detached'});
  }finally{await cdp.detach();}
}
async function reset(p){
  p.once('dialog',d=>d.accept());
  await p.click('#chessReset');
  assert.equal(await moves(p),'');
}
async function sequence(p,notation){
  for(const m of notation.split(' ')){
    await square(p,m.slice(0,2)).click();await square(p,m.slice(2)).click();
  }
}
try{
  browser=await chromium.launch({headless:true,executablePath});
  const w=await open('alice'),b=await open('bobby',true);
  await drag(w,'e2','e5');await drag(w,'e2',null);
  await position(w);await w.mouse.move(...await center(w,'e2'));await w.mouse.down();
  await w.mouse.move(...await center(w,'e4'));await w.keyboard.press('Escape');await w.mouse.up();
  assert.equal(await moves(w),'');
  assert.equal(await w.locator('.drag-source,.move,[data-square][aria-pressed=true]').count(),0);
  await square(w,'e2').press('Enter');await square(w,'e4').press('Space');
  await drag(w,'e7','e5',true);
  assert.equal(await moves(w),'1. e4 e5');
  await sequence(w,'g1f3 b8c6 f1c4 g8f6');
  await drag(w,'e1','g1',true);assert.match(await moves(w),/O-O$/);
  assert.equal(await square(w,'f1').getAttribute('aria-label'),'f1 White rook');
  await reset(w);
  await sequence(w,'e2e4 a7a6 e4e5 d7d5');
  await drag(w,'e5','d6',true);assert.equal(await square(w,'d5').locator('svg').count(),0);
  assert.match(await moves(w),/exd6$/);
  await reset(w);
  console.log('PASS mouse tracking, invalid/outside/Escape, keyboard and click, castling, en passant');
  await touch(b,'d2','d4',true);assert.equal(await moves(b),'');
  await touch(b,'d2','d4');assert.equal(await moves(b),'1. d4');
  await square(b,'d7').tap();await square(b,'d5').tap();
  assert.equal(await moves(b),'1. d4 d5');await reset(b);
  console.log('PASS Chromium touch drag, cancel and tap');
  await w.locator('[data-game-focus-toggle]').press('f');
  await w.waitForSelector('#nativeChess[data-game-focus-mode]');
  for(const type of ['q','r','b','n']){
    await sequence(w,'a2a4 h7h5 a4a5 h5h4 a5a6 h4h3 a6b7 h3g2');
    const before=await moves(w);
    if(type==='q'){
      await drag(w,'b7','a8',true);
      await w.keyboard.press('Escape');await w.waitForSelector('#chessDropPromotion',{state:'detached'});
      assert.equal(await moves(w),before);
    }
    assert.ok(await w.locator('#nativeChess[data-game-focus-mode]').count());
    await drag(w,'b7','a8',true);
    assert.equal(await moves(w),before);
    await w.click('#chessDropPromotion button[value='+type+']');
    assert.ok((await moves(w)).includes('bxa8='+type.toUpperCase()));
    await reset(w);
  }
  await w.keyboard.press('Escape');
  await w.waitForSelector('#nativeChess[data-game-focus-mode]',{state:'detached'});
  await sequence(b,'a2a4 h7h5 a4a5 h5h4 a5a6 h4h3 a6b7 h3g2');
  await touch(b,'b7','a8');
  await b.tap('#chessDropPromotion button[value=n]');
  assert.match(await moves(b),/bxa8=N/);
  await reset(b);
  console.log('PASS fullscreen promotion cancellation and Q/R/B/N from opening, mobile knight promotion');
  if(server){
    await w.click('#chessCreate');
    await w.waitForFunction(()=>/\d{6}/.test(document.querySelector('#chessGameStatus').textContent));
    const code=(await w.textContent('#chessGameStatus')).match(/\d{6}/)[0];
    await b.fill('#chessCode',code);await b.click('#chessJoin');
    await w.locator('#chessGameStatus').filter({hasText:'you: White'}).waitFor();
    await b.locator('#chessGameStatus').filter({hasText:'вы: Чёрные'}).waitFor();
    assert.equal(await b.locator('[data-square]').first().getAttribute('data-square'),'h1');
    const attempts=[];
    let fail=true;
    for(const p of [w,b])await p.route(origin+'/api/chess',r=>{
      if(r.request().postDataJSON().action==='move'){
        attempts.push(p===w?'white':'black');
        if(fail){fail=false;return r.abort();}
      }
      return r.continue();
    });
    await drag(b,'e7','e5');assert.deepEqual(attempts,[]);
    await drag(w,'f2','f3',true);
    await w.locator('#chessIssue').filter({hasText:'Action failed'}).waitFor();
    await w.waitForSelector('#chessLeave:enabled');
    assert.equal(await moves(w),'');
    const sync=async text=>{
      for(const p of [w,b])await p.waitForFunction(t=>document.querySelector('#chessMoves').textContent===t,text);
    };
    await drag(w,'f2','f3',true);await sync('1. f3');
    await touch(b,'e7','e5');await sync('1. f3 e5');
    await drag(w,'g2','g4',true);await sync('1. f3 e5 2. g4');
    await drag(b,'d8','h4',true);await sync('1. f3 e5 2. g4 Qh4#');
    await drag(w,'e2','e4');
    assert.deepEqual(attempts,['white','white','black','white','black']);
    assert.equal(await w.locator('.draggable-piece').count(),0);
    console.log('PASS two contexts, flipped black, wrong turn, network failure, retry by user, mate and no duplicate move');
  }
  assert.deepEqual(errors,[]);
}finally{await browser?.close();await server?.close();}
