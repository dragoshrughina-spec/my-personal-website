// Actual source account + game entry, synthetic local client/server only.
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
import assert from 'node:assert/strict';
const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH||'playwright');
const root=fileURLToPath(new URL('../',import.meta.url));
const allowed=/^\/(?:(?:index|account|games|tic-tac-toe|button|pixel|chess|battleship|friends|links)\.html|legal\/(?:ru|en|ro)\.html|(?:css|js|games)\/(?:vendor\/)?[\w.-]+\.(?:css|js|mjs|svg)|(?:favicon|icon-192)\.(?:ico|png))$/;
const types={js:'text/javascript',mjs:'text/javascript',css:'text/css',html:'text/html',ico:'image/x-icon',svg:'image/svg+xml',png:'image/png'};
const mock=String.raw`
const listeners=new Set();
export const client={
 auth:{onAuthStateChange(fn){listeners.add(fn);window.fixtureSession().then(session=>fn('INITIAL_SESSION',session));return {data:{subscription:{unsubscribe(){listeners.delete(fn)}}}};},getSession:async()=>({data:{session:await window.fixtureSession()}})},
 from(){const q={select(){return q},eq(){return q},maybeSingle(){return Promise.resolve({data:null,error:null})}};return q;},
 rpc(name,args){let token=null;const q={setHeader(key,value){if(key==='Authorization')token=value;return q;},then(ok,fail){return window.fixtureRPC(name,args||{},token).then(ok,fail);}};return q;}
};
window.fixtureAuthChanged=async()=>{const session=await window.fixtureSession();for(const fn of listeners)fn(session?'SIGNED_IN':'SIGNED_OUT',session);};
`;
const server=createServer(async(req,res)=>{
 const name=new URL(req.url,'http://localhost').pathname;
 if(!allowed.test(name))return res.writeHead(404).end();
 try{
 const body=name==='/js/community-session.js'?mock:name==='/js/site-settings.js'?'export {};':await readFile(root+name.slice(1));
 res.writeHead(200,{'content-type':types[name.split('.').pop()]+';charset=utf-8'}).end(body);
 }catch{res.writeHead(404).end();}
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const origin='http://127.0.0.1:'+server.address().port;
const A='00000000-0000-4000-8000-000000000001',B='00000000-0000-4000-8000-000000000002',V='dsv-policy-2026-12-24.1';
let actor=A,enabled=true,version=V,available=true,down=false;
const accepted=new Set(),linked=new Set(),calls=[];
const browser=await chromium.launch({headless:true,executablePath:process.argv[2]});
try{
 for(const width of [320,390,1280]){
  actor=A;enabled=true;version=V;available=true;down=false;accepted.clear();linked.clear();calls.length=0;
  const ctx=await browser.newContext({locale:'ru-RU',viewport:{width,height:850},serviceWorkers:'block'});
  await ctx.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
  await ctx.exposeFunction('fixtureSession',()=>actor?{user:{id:actor,email:'fixture@example.invalid'},access_token:'fixture-'+actor}:null);
  await ctx.exposeFunction('fixtureRPC',(name,args,token)=>{
    if(name!=='community_policy_status'&&name!=='community_policy_accept')return {data:null,error:null};
    if(down)return {data:null,error:{message:'Unavailable'}};
    // Test-only server records the explicit request, and refuses the wrong actor/version.
    const principal=token?.replace('Bearer fixture-','')||null;
    if(principal!==actor)return {data:null,error:{message:'Wrong session'}};
    calls.push({name,args,principal});
    if(name==='community_policy_accept'){
      if(!actor||args.p_version!==version||!available)return {data:null,error:{message:'Version unavailable'}};
      accepted.add(actor+'|'+version);
    }
    const signed=!!principal,has=accepted.has(principal+'|'+version);
    return {data:{userId:principal,enabled,version,acceptanceAvailable:signed&&available,accepted:has,acceptedAt:has?'2026-12-24T00:00:00Z':null,telegramLinked:linked.has(principal),fullAccess:!enabled||(has&&linked.has(principal))},error:null};
  });
  const p=await ctx.newPage();await p.goto(origin+'/account.html');
  const card=p.locator('#accountPolicy'),form=card.locator('form'),check=form.locator('[name=terms]');
  await form.waitFor();assert(!(await check.isChecked()));
  await form.locator('[type=submit]').click();assert.equal(calls.filter(c=>c.name==='community_policy_accept').length,0);
  assert(await card.locator('a[href="legal/ru.html#terms"]').isVisible());
  await card.locator('select').selectOption('ro');
  assert.equal(await card.getAttribute('lang'),'ro');assert(await card.locator('a[href="legal/ro.html#privacy"]').isVisible());
  await check.check();await form.locator('[type=submit]').click();await form.waitFor({state:'hidden'});
  assert.deepEqual(calls.filter(c=>c.name==='community_policy_accept'),[{name:'community_policy_accept',args:{p_version:V},principal:A}]);
  assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  // Existing profile remains available; accepted terms do not claim that Telegram is linked.
  await card.locator('[role=status]').filter({hasText:'Telegram'}).waitFor();
  await p.reload();await card.locator('[role=status]').filter({hasText:'Telegram'}).waitFor();assert(await form.isHidden());
  await p.goto(origin+'/tic-tac-toe.html');await p.locator('#policyGameAccess').waitFor();
  assert(await p.locator('main[data-policy-game]').isHidden());
  await p.locator('#policyGameAccess [role=status]').filter({hasText:'Telegram'}).waitFor();
  linked.add(A);await p.locator('#policyGameAccess button').click();await p.locator('main[data-policy-game]').waitFor();
  assert(await p.locator('#policyGameAccess').isHidden());
  linked.delete(A);await p.evaluate(()=>window.dispatchEvent(new Event('focus')));await p.locator('#policyGameAccess').waitFor();
  assert(await p.locator('main[data-policy-game]').isHidden());
  actor=B;await p.goto(origin+'/account.html');await form.waitFor();assert(!(await check.isChecked()));
  assert.equal(calls.filter(c=>c.name==='community_policy_accept').length,1);
  version='dsv-policy-next';await card.locator('[data-policy-retry]').click();
  await card.locator('[role=status]').filter({hasText:'не готова'}).waitFor();assert(await form.isHidden());
  actor=null;await p.goto(origin+'/games.html');assert(await p.locator('main').isVisible());
  for(const game of ['tic-tac-toe','button','chess','battleship','pixel']){
    await p.goto(origin+'/'+game+'.html');await p.locator('#policyGameAccess [role=status]').filter({hasText:'войди'}).waitFor();
    assert(await p.locator('main[data-policy-game]').isHidden());
  }
  enabled=false;await p.locator('#policyGameAccess button').click();await p.locator('main[data-policy-game]').waitFor();
  down=true;await p.evaluate(()=>window.dispatchEvent(new Event('focus')));await p.locator('#policyGameAccess [role=status]').filter({hasText:'Не удалось'}).waitFor();
  assert(await p.locator('main[data-policy-game]').isHidden());
  console.log('PASS version screen, RU/RO, no auto acceptance, user switching, guest catalog, all 5 game entry barriers, enabled/disabled/failure at '+width);
  await ctx.close();
 }
}finally{await browser.close();await new Promise(resolve=>server.close(resolve));}


import { isolatedBrowser } from './browser.mjs';
import { installChat, base as chatBase } from './fixtures/local-chat.mjs';
await isolatedBrowser(process.argv[2],async page=>{
  const errors=await installChat(page);
  await page.addInitScript(()=>{
    window.linked=false;window.writes=[];window.applications=0;
    window.fetch=async(url,init)=>{
      if(url.hostname!=='127.0.0.1')throw Error('Unexpected origin');
      const room=url.searchParams.get('room');
      if(room==='access')return Response.json({policyEnabled:true,verified:window.linked,application:window.linked?'approved':null,legend:true,legend_write:true});
      if(room==='application'){window.applications++;return Response.json({}, {status:409});}
      if(init.method==='POST'){window.writes.push(room);return Response.json({sent:true});}
      return Response.json({messages:[{id:'12345678-1234-4234-8234-123456789012',author_name:'Test',author_username:'alice',created_at:new Date().toISOString(),body:'fixture'}]});
    };
  });
  await page.setViewportSize({width:390,height:850});
  await page.goto(chatBase+'chats.html');
  const apply=page.locator('#applyForChat'),form=page.locator('#chatSend');
  await page.locator('#chatAccess').filter({hasText:'Telegram'}).waitFor();
  assert(await apply.isHidden());assert(await form.isHidden());
  const legend=page.locator('#chatRooms button').nth(1);await legend.click();await form.waitFor();
  await page.locator('#publicRoom').click();assert(await form.isHidden());
  await page.evaluate(()=>{window.linked=true;window.dispatchEvent(new Event('focus'));});
  await form.waitFor();assert(await apply.isHidden());
  await form.locator('textarea').fill('test only');await form.locator('[type=submit]').click();
  await page.waitForFunction(()=>window.writes.includes('public'));
  await page.evaluate(()=>{window.linked=false;window.dispatchEvent(new Event('focus'));});
  await form.waitFor({state:'hidden'});assert(await apply.isHidden());
  assert.equal(await page.evaluate(()=>window.applications),0);
  await page.evaluate(()=>window.sign(null));await page.locator('#chatMessages').filter({hasText:'fixture'}).waitFor();
  assert(await form.isHidden());assert(await apply.isHidden());assert.deepEqual(errors,[]);
  console.log('PASS public chat Telegram gate, no applications, separate Legends, unlink and guest read');
});
