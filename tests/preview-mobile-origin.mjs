// Run with: node tests/preview-mobile-origin.mjs /absolute/pglite/index.js webkit|chromium /absolute/browser
// Browser + PGlite exclusively on loopback. Run with WebKit to reproduce the original Origin:null bug.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {startPreview} from '../preview/multiplayer.mjs';
const [engine,kind,executablePath]=process.argv.slice(2);
assert.ok(['webkit','chromium'].includes(kind));
const pw=createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright');
const preview=await startPreview({engine,port:0});
let browser;
try {
  browser=await pw[kind].launch({executablePath,headless:true});
  const ctx=await browser.newContext({hasTouch:true,isMobile:true,viewport:{width:390,height:844},serviceWorkers:'block'});
  const {origin,invitations}=preview;
  // Allow localhost requests to reach the server directly, without header interception.
  await ctx.route(url=>url.origin!==origin,r=>r.abort());
  const page=await ctx.newPage();
  const received=new Map();
  page.on('response',r=>{
    const path=new URL(r.url()).pathname;
    if(r.request().method()==='POST')received.set(path,r);
  });
  await page.goto(origin);
  await page.fill('[name=code]',invitations.alice);
  await page.click('form button');
  await page.waitForURL(origin+'/friends.html');
  await page.waitForFunction(()=>document.querySelector('[data-demo-banner]')?.textContent.includes('@alice'));
  const rpc=await page.evaluate(async()=>{
    const {client}=await import('/js/community-session.js');
    return client.rpc('friends_mvp',{operation:'friends'});
  });
  assert.equal(rpc.error,null);assert.deepEqual(rpc.data,[]);
  for(const path of ['/api/login','/api/me','/api/rpc']){
    const r=received.get(path);
    assert.equal(r?.status(),200,path);
    const h=await r.request().allHeaders();
    assert.equal(h.origin,origin,path+' origin');
    if(h.referer)assert.equal(h.referer,origin+'/',path+' must not send page paths or query data');
  }
  console.log('PASS '+kind+': mobile login, session bootstrap, authenticated RPC, matching Origin and no path in Referer');
}finally{await browser?.close();await preview.close();}
