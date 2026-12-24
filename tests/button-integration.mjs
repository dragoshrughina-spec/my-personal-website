import {disabledPolicyFixture} from './fixtures/disabled-policy.mjs';
// node tests/button-integration.mjs ABSOLUTE_PGLITE_PATH CHROMIUM_EXECUTABLE
// Real page, IndexedDB transactions, tabs and PostgreSQL functions. Only the SDK transport,
// identities and injected network failures are simulated. No hosted requests.
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright');
const { PGlite } = await import(pathToFileURL(process.argv[2]));
const db = new PGlite();
const browser = await chromium.launch({executablePath:process.argv[3],headless:true});
const origin = 'http://127.0.0.1:8046';
const errors = [];
const players = Array.from({length:12}, (_,i) => '00000000-0000-4000-8000-' + String(i+1).padStart(12,'0'));
const [a,b] = players;
const key = 'dragos:button:v1:' + a;
const sends = [];

async function rpc(id, name, args) {
  assert.ok(!id || players.includes(id));
  assert.ok(['button_stats','save_button_batch'].includes(name));
  const save = name === 'save_button_batch';
  if (save) {
    assert.deepEqual(Object.keys(args).sort(), ['batch_id','clicks','expected_player']);
    sends.push(args);
  }
  try {
    const data = await db.transaction(async tx => {
      if (id) {
        await tx.exec('set local role authenticated');
        await tx.query("select set_config('test.uid',$1,true)",[id]);
      } else await tx.exec('set local role anon');
      return (await tx.query(save
        ? 'select public.save_button_batch(batch_id=>$1,clicks=>$2,expected_player=>$3)'
        : 'select public.button_stats() as value',
        save ? [args.batch_id,args.clicks,args.expected_player] : [])).rows[0].value ?? null;
    });
    return {data,error:null};
  } catch(e) {
    if (!['P0001','42501'].includes(e.code)) throw e;
    return {data:null,error:{message:e.message,code:e.code}};
  }
}

const sdk = `
let user='${a}', notify;
window.switchUser = id => { user=id; notify(id?'SIGNED_IN':'SIGNED_OUT', id ? {user:{id}} : null); };
export const client = {
  auth:{ onAuthStateChange(fn){ notify=fn; fn('INITIAL_SESSION',{user:{id:user}}); } },
  from(){return {select(){return this;},eq(){return this;},async maybeSingle(){
    return {data:{display_name:'Fixture',username:'fixture'}};
  }};},
  async rpc(name,args){
    const response = await window.rpc(user,name,args);
    if(name==='save_button_batch' && window.dropOnce) {
      window.dropOnce=false;
      throw Error('lost acknowledgement');
    }
    if(name==='save_button_batch' && window.pauseOnce) {
      window.pauseOnce=false;
      await new Promise(done=>{window.release=()=>{delete window.release; done();};});
    }
    return response;
  }
};`;

try {
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create schema auth; create schema private_community;
    create function auth.uid() returns uuid language sql as $$
      select nullif(current_setting('test.uid',true),'')::uuid
    $$;
    create table auth.users(id uuid primary key,banned_until timestamptz);
    create table public.community_profiles(user_id uuid primary key,display_name text,username text,avatar text);
    create table private_community.account_admin_state(user_id uuid primary key,blocked_at timestamptz);
    create function public.profile_is_site_owner(uuid) returns boolean language sql as $$select false$$;
  `);
  await db.exec(await readFile('supabase/migrations/20261207000000_game_statistics.sql','utf8'));
  for (const [i,id] of players.entries()) {
    await db.query('insert into auth.users values($1,null)',[id]);
    await db.query("insert into public.community_profiles values($1,$2,$2,'🐾')",[id,'user'+i]);
    if (i>1) await db.query("insert into private_community.game_totals(player,game,metric,score) values($1,'button','clicks',$2)",[id,i]);
  }
  const context = await browser.newContext({viewport:{width:320,height:740},hasTouch:true,locale:'ru-RU',serviceWorkers:'block'});
  context.setDefaultTimeout(9000);
  context.on('page', p=>p.on('pageerror',e=>errors.push(e.message)));
  await context.exposeFunction('rpc',rpc);
  await context.route('**/*',route=>{
    const url = new URL(route.request().url());
    if (url.origin!==origin) return route.abort();
    if(url.pathname==='/js/community-session.js') return route.fulfill({body:disabledPolicyFixture(sdk),contentType:'text/javascript'});
    if(!/^\/(button\.html|css\/[\w.-]+\.css|js\/(button-game|social-locale|policy-state|policy-game-entry)\.js)$/.test(url.pathname)) return route.abort();
    return route.fulfill({path:resolve(url.pathname.slice(1))});
  });
  async function open() {
    const p=await context.newPage();
    await p.goto(origin+'/button.html');
    await p.locator('#pointButton:enabled').waitFor();
    return p;
  }
  const score=(p,n)=>p.waitForFunction(v=>document.getElementById('myClicks').textContent===String(v),n);
  const press=(p,n)=>p.evaluate(n=>{for(let i=0;i<n;i++) document.getElementById('pointButton').click();},n);
  const stored=(p,n)=>p.waitForFunction(async ([key,n])=>{
    const db=await new Promise((resolve,reject)=>{
      const request=indexedDB.open('dragos-button');
      request.onsuccess=()=>resolve(request.result);
      request.onerror=()=>reject(request.error);
    });
    try {
      return await new Promise((resolve,reject)=>{
        const q=db.transaction('queues').objectStore('queues').get(key);
        q.onsuccess=()=>resolve(q.result?.waiting===n);
        q.onerror=()=>reject(q.error);
      });
    } finally { db.close(); }
  },[key,n]);
  const page = await open();
  await score(page,0);
  assert.equal(await page.textContent('#totalClicks'),'65');
  assert.equal(await page.locator('#leaders li').count(),3);
  await page.click('#moreRanks');
  assert.equal(await page.locator('#leaders li').count(),10);
  assert.match(await page.textContent('#rankTitle'),/10/);
  await page.click('#moreRanks');
  for (const [width,height] of [[320,700],[390,844],[844,390],[768,1024],[1440,900]]) {
    await page.setViewportSize({width,height});
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true, 'overflow at '+width);
  }
  await page.setViewportSize({width:360,height:760});
  const target=page.locator('#pointButton');
  assert.equal(await target.evaluate(e=>getComputedStyle(e).touchAction),'manipulation');
  await context.setOffline(true);
  await page.waitForFunction(()=>!navigator.onLine);
  await target.tap();
  await target.tap();
  assert.equal(await page.evaluate(()=>visualViewport.scale),1);
  await press(page,5);
  await stored(page,7);
  assert.equal(sends.length,0);
  await context.setOffline(false);
  await score(page,7);
  assert.equal(await page.textContent('#myPlace'),'5');
  assert.equal(await page.textContent('#totalClicks'),'72');

  // Simulate a committed RPC whose response was lost, including a reload.
  await page.evaluate(()=>{window.dropOnce=true;});
  await press(page,4);
  await page.locator('#saveClicks').filter({hasText:'Повторим'}).waitFor();
  const lost = sends.at(-1);
  await page.reload();
  await page.locator('#saveClicks').filter({hasText:'Сохранено'}).waitFor();
  await score(page,11);
  assert.equal(sends.filter(b=>b.batch_id===lost.batch_id).length,2);
  assert.deepEqual(sends.at(-1),lost);
  assert.equal((await rpc(a,'button_stats')).data.mine,11);
  assert.equal((await rpc(a,'save_button_batch',{...lost,clicks:3})).error.message,'invalid_batch');

  await page.evaluate(()=>{window.pauseOnce=true;});
  await press(page,3);
  await page.waitForFunction(()=>window.release);
  await page.evaluate(id=>window.switchUser(id),b);
  await score(page,0);
  await page.evaluate(()=>{window.release(); window.switchUser(null);});
  await page.locator('#accessHint').filter({hasText:'войди'}).waitFor();
  assert.ok(await target.isDisabled());
  assert.equal(await page.textContent('#myClicks'),'—');
  assert.equal((await rpc(b,'button_stats')).data.mine,0);
  await page.evaluate(id=>window.switchUser(id),a);
  await score(page,14);
  await page.locator('#saveClicks').filter({hasText:'Сохранено'}).waitFor();
  await page.evaluate(()=>{window.pauseOnce=true;});
  await press(page,1);
  await page.waitForFunction(()=>window.release);
  await page.evaluate(()=>{window.switchUser(null); window.release();});
  assert.ok(await target.isDisabled());
  await page.evaluate(id=>window.switchUser(id),a);
  await score(page,15);

  await page.locator('#saveClicks').filter({hasText:'Сохранено'}).waitFor();
  const other = await open();
  await Promise.all([press(page,67),press(other,53)]);
  await Promise.all([score(page,135),score(other,135)]);
  assert.equal(await page.textContent('#totalClicks'),'200');
  assert.equal(await page.textContent('#myPlace'),'1');
  assert.match(await other.locator('#leaders li').first().textContent(),/user0.*135/);
  assert.ok(sends.every(batch=>batch.expected_player===a && batch.clicks<=100));
  const valid = {batch_id:Date.now()+'-'+randomUUID(),expected_player:a,clicks:1};
  assert.equal((await rpc(b,'save_button_batch',valid)).error.message,'profile_required');
  assert.equal((await rpc(null,'save_button_batch',valid)).error.code,'42501');
  assert.equal((await rpc(a,'save_button_batch',{...valid,clicks:101})).error.message,'invalid_batch');
  assert.equal((await rpc(a,'save_button_batch',{...valid,clicks:95})).error.message,'rate_limit');
  assert.equal((await rpc(a,'save_button_batch',{...valid,batch_id:(Date.now()-700000)+'-'+randomUUID()})).error.message,'expired_batch');
  assert.equal((await rpc(a,'button_stats')).data.mine,135);
  // Verify the durable queue itself before the server can reconcile the UI.
  await context.setOffline(true);
  await Promise.all([page,other].map(p=>p.waitForFunction(()=>!navigator.onLine)));
  await Promise.all([press(page,67),press(other,53)]);
  await Promise.all([stored(page,120),stored(other,120)]);
  assert.equal((await rpc(a,'button_stats')).data.mine,135);
  await other.evaluate(k=>{localStorage.setItem(k, JSON.stringify({waiting:3,batch:null}));},'dragos:button:v1:'+players[2]);
  await other.evaluate(id=>window.switchUser(id),players[2]);
  await storedForLegacy(other);
  async function storedForLegacy(p) {
    await p.locator('#saveClicks').filter({hasText:'Ждут подтверждения: 3'}).waitFor();
    assert.ok(await p.evaluate(k=>JSON.parse(localStorage.getItem(k)).migrated,'dragos:button:v1:'+players[2]));
  }
  assert.deepEqual(errors,[]);
  console.log('PASS button: offline touch, reload, lost response, auth races, two tabs, scores, ranks, rate/expiry/permissions and 320–1440 px');
} finally { await browser.close(); await db.close(); }
