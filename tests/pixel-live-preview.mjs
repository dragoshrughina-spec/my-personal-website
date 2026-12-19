// Actual HTTP + PostgreSQL in WASM. Ably is replaced by a local SSE relay.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {startPreview} from '../preview/multiplayer.mjs';
const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright');
const preview=await startPreview({engine:process.argv[2],port:0});
const {origin,invitations}=preview;
const faults=[];
let browser;
try{
  browser=await chromium.launch({headless:true,executablePath:process.argv[3]});
  const open=async(user,width)=>{
    const ctx=await browser.newContext({locale:'en-US',viewport:{width,height:820},serviceWorkers:'block'});
    ctx.setDefaultTimeout(9000);
    await ctx.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
    const p=await ctx.newPage();
    p.on('pageerror',e=>faults.push(e.message));
    p.reads=0;
    p.on('request',r=>{if(r.url()===origin+'/api/rpc' && r.postDataJSON().name==='pixel_board')p.reads++;});
    await p.goto(origin);
    await p.fill('[name=code]',invitations[user]);
    await p.click('form button');
    await p.waitForURL(origin+'/friends.html');
    await p.goto(origin+'/pixel.html');
    await connected(p,0);
    return p;
  };
  function connected(p,n){
    return p.waitForSelector('#pixelGame[data-stream="connected"][data-revision="'+n+'"]');
  }
  const streams=async count=>{
    const until=performance.now()+6000;
    while(preview.streamCount()!==count && performance.now()<until) await new Promise(resolve=>setTimeout(resolve,25));
    assert.equal(preview.streamCount(),count);
  };
  const [a,b]=await Promise.all([open('alice',1280),open('bobby',390)]);
  const both=n=>Promise.all([connected(a,n),connected(b,n)]);
  const board=()=>a.evaluate(async()=> (await (await import('./js/community-session.js')).client.rpc('pixel_board')).data);
  const {eventId}=await board();
  const control=(op,args={})=>preview.pixelControl(op,{eventId,confirm:true,...args});
  const pick=async(p,color)=>{
    await p.fill('#pixelX','9');await p.fill('#pixelY','12');
    await p.locator('#pixelPalette button').nth(color).click();
  };
  assert.equal(preview.streamCount(),2);
  const tab=await a.context().newPage();
  tab.on('pageerror',e=>faults.push(e.message));
  // Hold the first ranking read until the post-attach reconciliation finishes.
  let unblock,rankReads=0;
  const hold=new Promise(r=>{unblock=r});
  await tab.route(origin+'/api/rpc',async route=>{
    if(route.request().postDataJSON().name==='pixel_stats'){rankReads++;await hold;}
    await route.fallback();
  });
  await tab.goto(origin+'/pixel.html');
  await connected(tab,0);
  await streams(3);
  unblock();
  await tab.waitForFunction(()=>document.querySelector('#pixelStats').textContent.includes('Moves '));
  assert.equal(rankReads,1,'do not duplicate the pending ranking read after attach');
  await Promise.all([pick(a,2),pick(b,1)]);
  const reads=b.reads;
  await a.click('#pixelPlace');
  await both(1);
  await connected(tab,1);
  await tab.goto('about:blank');
  await streams(2);
  await tab.close();
  console.log('PASS same session in two tabs, shared event, single in-flight ranking read, stream detached on exit');
  assert.equal(b.reads,reads,'incoming cell must not fetch the board');
  await a.waitForSelector('#pixelPlace:disabled');
  await control('cooldown',{cooldown:86400});
  await both(2);
  assert.match(await a.textContent('#pixelAccess'),/86\d{3}/);
  await control('cooldown',{cooldown:1});
  await both(3);
  await a.waitForSelector('#pixelPlace:enabled');
  await control('pause'); await both(4);
  assert.ok(await b.isDisabled('#pixelPlace'));
  await control('resume');await both(5);
  await Promise.all([a.click('#pixelPlace'),b.click('#pixelPlace')]);
  await both(7);
  const saved=await board();
  assert.equal(saved.cells.length,1);
  const color=saved.palette[saved.cells[0][2]];
  for(const page of [a,b]){
    assert.equal(await page.locator('#pixelBoard').evaluate(el=>{
      const x=n=>Math.floor((n+.5)*el.width/100);
      return '#'+Array.from(el.getContext('2d').getImageData(x(8),x(11),1,1).data).slice(0,3)
        .map(n=>n.toString(16).padStart(2,'0')).join('').toUpperCase();
    }),color);
  }
  await control('undo',{revisions:[6,7]});await both(8);
  assert.deepEqual((await board()).cells,[[8,11,2]]);
  await b.reload();await connected(b,8);
  await b.evaluate(()=>{
    Object.defineProperty(document,'hidden',{configurable:true,value:true});
    document.dispatchEvent(new Event('visibilitychange'));
  });
  const before=b.reads;
  await control('pause');await connected(a,9);
  assert.equal(await b.getAttribute('#pixelGame','data-stream'),'closed');
  assert.equal(b.reads,before);
  await b.evaluate(()=>{delete document.hidden;document.dispatchEvent(new Event('visibilitychange'));});
  await connected(b,9);
  await control('resume');await both(10);
  const beforeOffline=b.reads;
  await b.context().setOffline(true);
  await b.waitForFunction(()=>navigator.onLine===false && document.querySelector('#pixelGame').dataset.stream==='closed');
  await streams(1);
  await control('finish');await connected(a,11);
  await b.click('#pixelRefresh');
  assert.equal(b.reads,beforeOffline);
  assert.equal(await b.getAttribute('#pixelGame','data-revision'),'10');
  await b.context().setOffline(false);
  await connected(b,11);
  await streams(2);
  assert.ok(b.reads>beforeOffline);
  console.log('PASS real browser offline/online, no offline RPC, missed revision restored without reload');
  await control('archive');await both('');
  const created=await control('create',{title:'Next round',size:50,palette:['#112233','#FFFFFF'],cooldown:7});
  await both(0);
  assert.notEqual(created.eventId,eventId);
  assert.match(await b.textContent('#pixelEvent'),/Next round.*50×50.*7/);
  await b.click('#demo button');await b.waitForURL(origin+'/login');
  assert.equal(preview.streamCount(),1);
  assert.deepEqual(faults,[]);
  console.log('PASS loopback SSE: 2 contexts, no reads per delta, cooldown up/down, same cell, undo, visibility, offline, reload, rollover, logout');
}finally{await browser?.close();await preview.close();}
