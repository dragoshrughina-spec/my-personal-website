// Local gameplay via the actual pages. Auth and Ably are isolated fixtures.
// Optional --trace writes only synthetic RPC operations/results to stdout.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {startPreview} from '../preview/multiplayer.mjs';
import {serveAdminFixture} from './fixtures/pixel-admin-page.mjs';
const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright');
const trace=[],faults=[];
const log=message=>console.error(message);
const server=await startPreview({engine:process.argv[2],port:0});
const {origin}=server;
let browser;
try {
  browser=await chromium.launch({executablePath:process.argv[3],headless:true});
  async function page(width){
    const ctx=await browser.newContext({locale:'en-US',viewport:{width,height:820},serviceWorkers:'block'});
    await ctx.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
    const p=await ctx.newPage();
    p.setDefaultTimeout(10000);
    p.on('pageerror',e=>faults.push(e.name));
    return p;
  }
  const connected=(p,n)=>p.waitForSelector('#pixelGame[data-stream="connected"][data-revision="'+n+'"]');
  async function enter(user,width,x,color){
    const p=await page(width);
    await p.goto(origin);
    await p.fill('[name=code]',server.invitations[user]);
    await p.click('form button');
    await p.waitForURL(origin+'/friends.html');
    await p.goto(origin+'/pixel.html');
    await connected(p,0);
    await p.fill('#pixelX',String(x));
    await p.fill('#pixelY','12');
    await p.locator('#pixelPalette button').nth(color).click();
    return p;
  }
  const [a,b,owner]=await Promise.all([enter('alice',1280,10,3),enter('bobby',390,11,4),page(360)]);
  const both=n=>Promise.all([connected(a,n),connected(b,n)]);
  const read=()=>a.evaluate(async()=>{
    const {client}=await import('./js/community-session.js');
    const {data}=await client.rpc('pixel_board');
    const {data:stats}=await client.rpc('pixel_stats',{p_event:data.eventId,p_limit:3});
    return {revision:data.revision,cells:data.cells.sort((a,b)=>a[0]-b[0]),total:stats.total,cooldown:data.cooldown};
  });
  await serveAdminFixture(owner,origin);
  await owner.route(origin+'/api/fixture-posts**',async route=>{
    const req=route.request();
    if(new URL(req.url()).searchParams.get('mode')!=='pixel-admin')return route.fulfill({json:{}});
    // Playwright binding, never an administrative endpoint in the HTTP server.
    if(req.method()!=='POST' || req.headers().authorization!=='Bearer test-only')
      return route.fulfill({status:403});
    const {operation,args}=req.postDataJSON();
    if(!['list','history','cooldown','undo'].includes(operation))return route.fulfill({status:400});
    try {
      const result=await server.pixelControl(operation,args);
      trace.push({operation,args,result});
      await route.fulfill({json:result});
    } catch {
      faults.push('control:'+operation);
      await route.fulfill({status:500});
    }
  });
  await owner.goto(origin+'/admin.html?owner#pixel');
  const panel=owner.locator('#pixelAdmin');
  const button=name=>panel.getByRole('button',{name,exact:true});
  const act=async name=>{
    owner.once('dialog',d=>d.accept());
    await button(name).click();
  };
  async function interval(seconds,n){
    await panel.locator('[name=runtimeCooldown]').fill(String(seconds));
    await act('Change interval');
    await panel.getByText(new RegExp(' · '+seconds+' s · ')).waitFor();
    await both(n);
  }
  await button('History').waitFor();
  await Promise.all([a.click('#pixelPlace'),b.click('#pixelPlace')]);
  await both(2);
  const pair=[[9,11,3],[10,11,4]];
  assert.deepEqual(await read(),{revision:2,cells:pair,total:2,cooldown:60});
  await a.waitForSelector('#pixelPlace:disabled');
  log('PASS two independent players, different cells and SQL score');
  await interval(120,3);
  await a.waitForSelector('#pixelPlace:disabled');
  await interval(1,4);
  await a.waitForSelector('#pixelPlace:enabled');
  // Repaint the other player's cell, then undo just this new move.
  await a.fill('#pixelX','11');
  await a.locator('#pixelPalette button').nth(5).click();
  await a.click('#pixelPlace');
  await both(5);
  assert.deepEqual(await read(),{revision:5,cells:[[9,11,3],[10,11,5]],total:3,cooldown:1});
  await button('History').click();
  await panel.locator('input[type=checkbox][value="5"]').check();
  await act('Undo selected moves');
  await panel.locator('li').filter({hasText:/#5 .*undone/}).waitFor();
  await both(6);
  assert.deepEqual(await read(),{revision:6,cells:pair,total:2,cooldown:1});
  async function restored(p){
    const matches=await p.locator('#pixelBoard').evaluate(canvas=>{
      const point=n=>Math.floor((n+.5)*canvas.width/100);
      const pixel=canvas.getContext('2d').getImageData(point(10),point(11),1,1).data;
      const rgb='#'+Array.from(pixel.slice(0,3),n=>n.toString(16).padStart(2,'0')).join('').toUpperCase();
      return rgb===document.querySelectorAll('#pixelPalette button')[4].title && pixel[3]===255;
    });
    assert.ok(matches,'restored previous colour must reach both canvases');
  }
  await Promise.all([restored(a),restored(b)]);
  await interval(60,7);
  await b.reload();
  await connected(b,7);
  await restored(b);
  await b.waitForSelector('#pixelPlace:disabled');
  assert.deepEqual(await read(),{revision:7,cells:pair,total:2,cooldown:60});
  assert.deepEqual(trace.map(t=>t.operation),['list','cooldown','list','cooldown','list','history','undo','history','cooldown','list']);
  assert.deepEqual(trace[6].args.revisions,[5]);
  assert.deepEqual(faults,[]);
  log('PASS admin.html -> SQL -> local SSE -> both canvases, cooldown 60/120/1/60, undo, history and mobile reload');
  if(process.argv[4]==='--trace')process.stdout.write(JSON.stringify(trace));
}finally{await browser?.close();await server.close()}
