// Usage: PLAYWRIGHT_PATH=... node test.mjs <synthetic-artifact-dir> <chromium>
// Real bundled SDK + actual account/policy/Telegram UI; no external network.
import assert from 'node:assert/strict';
import {readFile,readdir} from 'node:fs/promises';
import {resolve,extname,join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {ASSET_PATHS,PREVIEW_ORIGIN,PREVIEW_SUPABASE} from './asset-list.mjs';
const output=resolve(process.argv[2]||'');
const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH||'playwright');
const worker=(await import(pathToFileURL(join(output,'worker.mjs')))).default;
const manifest=JSON.parse(await readFile(join(output,'manifest.json'),'utf8'));
assert.equal(manifest.mode,'synthetic-invalid-key');
assert.equal(manifest.phoneMode,'not-requested-or-stored');
assert.equal(manifest.migrationSha256,createHash('sha256').update(await readFile(new URL('../../supabase/migrations/20261224133649_telegram_link_mvp.sql',import.meta.url))).digest('hex'));
const config=JSON.parse(await readFile(new URL('./wrangler.preview.example.json',import.meta.url),'utf8'));
assert.equal(config.name,'dragosvsegda-account-preview');
assert.equal(config.main,'worker.mjs');
assert.deepEqual(config.assets,{directory:'./assets',binding:'ASSETS',run_worker_first:true,html_handling:'none',not_found_handling:'none'});
assert.equal(config.preview_urls,false);assert.equal(config.observability.enabled,false);
assert(!config.routes&&!config.route&&!config.triggers&&!config.vars);
assert(!(await readdir(output)).some(x=>x.startsWith('wrangler.')));
assert.deepEqual(new Set(Object.keys(manifest.assets)),ASSET_PATHS);
for(const [path,digest] of Object.entries(manifest.assets)){
  assert.equal(createHash('sha256').update(await readFile(join(output,'assets',path.slice(1)))).digest('hex'),digest);
}
const mime={'.html':'text/html; charset=utf-8','.css':'text/css','.js':'application/javascript','.mjs':'application/javascript','.ico':'image/x-icon','.png':'image/png','.txt':'text/plain'};
const served=[];
const binding={async fetch(req){
  const u=new URL(req.url);assert.equal(u.origin,'https://assets.local');
  assert.equal(u.search,'');assert.equal(req.headers.get('Referer'),null);assert.equal(req.headers.get('Cookie'),null);
  served.push(u.pathname);
  assert(ASSET_PATHS.has(u.pathname));
  return new Response(req.method==='HEAD'?null:await readFile(join(output,'assets',u.pathname.slice(1))),{headers:{'Content-Type':mime[extname(u.pathname)]}});
}};
const callbackPath='/account.html?telegram=callback&code=SYNTH_VALUE&state='+('A'.repeat(43));
const raw=await worker.fetch(new Request(PREVIEW_ORIGIN+callbackPath,{headers:{Referer:'https://example.invalid/ignore',Cookie:'not-forwarded=1'}}),{ASSETS:binding});
assert.equal(raw.status,200);assert.equal(raw.headers.get('location'),null);assert.equal(raw.headers.get('referrer-policy'),'no-referrer');
assert.equal(raw.headers.get('cache-control'),'no-store');assert(raw.headers.get('content-security-policy').includes('connect-src '+PREVIEW_SUPABASE));
assert((await raw.text()).includes('id="accountTelegram"'));assert.equal(served.at(-1),'/account.html');
for(const [url,code] of [
  [PREVIEW_ORIGIN+'/account?telegram=callback',404],
  [PREVIEW_ORIGIN+'/games.html',404],
  [PREVIEW_ORIGIN+'/js/site-settings.js',404],
  [PREVIEW_ORIGIN+'/manifest.json',404],
  ['https://example.invalid/account.html',421],
]) assert.equal((await worker.fetch(new Request(url),{ASSETS:binding})).status,code);
assert.equal((await worker.fetch(new Request(PREVIEW_ORIGIN+'/account.html'),{ASSETS:{fetch:()=>Response.redirect(PREVIEW_ORIGIN+'/account',307)}})).status,502);
assert.equal((await worker.fetch(new Request(PREVIEW_ORIGIN+'/account.html'),{ASSETS:{fetch:()=>new Response('wrong',{headers:{'Content-Type':'text/plain'}})}})).status,502);
const head=await worker.fetch(new Request(PREVIEW_ORIGIN+'/account.html',{method:'HEAD'}),{ASSETS:binding});
assert.equal(head.status,200);assert.equal(await head.text(),'');
console.log('PASS exact callback, header protection, strict asset/host scope, redirect/mime fail-closed, HEAD and integrity');

const server=createServer(async(req,res)=>{
  try {
    // Exercise the same Worker and ASSETS code. Only this local adapter maps
    // the loopback transport to its fixed hosted origin; no request leaves it.
    const incoming=new URL(req.url,PREVIEW_ORIGIN);
    const response=await worker.fetch(new Request(incoming,{method:req.method}),{ASSETS:binding});
    res.writeHead(response.status,Object.fromEntries(response.headers));
    res.end(Buffer.from(await response.arrayBuffer()));
  }catch{res.writeHead(500);res.end();}
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const origin='http://127.0.0.1:'+server.address().port;
const actor='11111111-1111-4111-8111-111111111111';
const user={id:actor,email:'fixture@example.invalid',aud:'authenticated',role:'authenticated',email_confirmed_at:'2026-12-20T00:00:00.000Z',created_at:'2026-12-20T00:00:00.000Z',app_metadata:{provider:'email',providers:['email']},user_metadata:{},identities:[]};
const enc=x=>Buffer.from(JSON.stringify(x)).toString('base64url');
const accessToken=enc({typ:'JWT',alg:'HS256'})+'.'+enc({sub:actor,aud:'authenticated',role:'authenticated',exp:Math.floor(Date.now()/1000)+3600,iat:Math.floor(Date.now()/1000)})+'.synthetic';
const state='A'.repeat(43),code='SYNTHETIC_TG_CALLBACK_123',policyVersion='dsv-policy-2026-12-24.1';
const fixtureLink={username:'preview_fixture_tg',linkedAt:'2026-12-24T14:01:00.000Z'};
let accepted=false,link=null,starts=0,finishes=0,pkce=0,acceptCalls=0,signups=0,signins=0,unlinks=0;
const unexpected=[],authRequests=[],telegramRequests=[],providerRequests=[];
const browser=await chromium.launch({headless:true,executablePath:process.argv[3],args:['--no-sandbox','--disable-dev-shm-usage','--disable-background-networking']});
try{
  const context=await browser.newContext({viewport:{width:390,height:844},serviceWorkers:'block'});
  await context.route('**/*', async route=>{
    const req=route.request(), url=new URL(req.url());
    if(url.origin===origin) return route.continue();
    // Every external request is fulfilled by a fixture or aborted, never continued.
    if(url.origin==='https://oauth.telegram.org'){
      providerRequests.push({url,referrer:req.headers().referer});
      return route.fulfill({status:200,contentType:'text/html',body:'<h1>Synthetic provider, no Telegram request</h1>'});
    }
    if(url.origin!==PREVIEW_SUPABASE){unexpected.push(url.origin+url.pathname);return route.abort();}
    const responseHeaders={'access-control-allow-origin':'*','access-control-allow-methods':'GET, POST, PATCH, OPTIONS','access-control-allow-headers':'*','cache-control':'no-store'};
    const json=(body,status=200)=>route.fulfill({status,headers:responseHeaders,contentType:'application/json',body:JSON.stringify(body)});
    if(req.method()==='OPTIONS')return route.fulfill({status:204,headers:responseHeaders});
    const auth=req.headers().authorization;
    const authorized=auth==='Bearer '+accessToken;
    let body;
    try{body=req.postDataJSON();}catch{}
    if(url.pathname.startsWith('/auth/v1/'))authRequests.push(url.pathname+url.search);
    if(url.pathname==='/auth/v1/signup'){
      signups++;assert.equal(body.email,'fixture@example.invalid');
      assert.equal(url.searchParams.get('redirect_to'),origin+'/account.html');
      return json(user);
    }
    if(url.pathname==='/auth/v1/token'){
      if(url.searchParams.get('grant_type')==='pkce'){pkce++;return json({message:'No PKCE exchange for Telegram'},400);}
      assert.equal(url.searchParams.get('grant_type'),'password');signins++;
      assert.equal(body.email,'fixture@example.invalid');
      return json({access_token:accessToken,refresh_token:'synthetic-refresh',token_type:'bearer',expires_in:3600,user});
    }
    if(url.pathname==='/auth/v1/user')return json(user);
    if(url.pathname==='/auth/v1/logout')return route.fulfill({status:204,headers:responseHeaders});
    if(url.pathname==='/rest/v1/community_profiles')return json({display_name:'Fixture',username:'preview_fixture',avatar:'🐾'});
    if(url.pathname.startsWith('/rest/v1/rpc/')){
      const name=url.pathname.split('/').at(-1);
      if(name==='community_policy_accept'){assert(authorized);assert.equal(body.p_version,policyVersion);accepted=true;acceptCalls++;}
      if(name==='community_policy_status'||name==='community_policy_accept')return json({userId:authorized?actor:null,enabled:true,version:policyVersion,acceptanceAvailable:true,accepted:authorized&&accepted,acceptedAt:accepted?'2026-12-24T14:00:00Z':null,telegramLinked:authorized&&!!link,fullAccess:authorized&&accepted&&!!link});
      if(name==='community_account_can_participate')return json(authorized&&accepted&&!!link);
      if(name==='profile_is_site_owner')return json(false);
      if(name==='community_my_support_requests')return json([]);
      // Profile statistics are empty in this synthetic account.
      return json(null);
    }
    if(url.pathname==='/functions/v1/telegram-link'){
      assert(authorized);assert.equal(req.headers().referer,undefined);
      telegramRequests.push(body.action);
      if(body.action==='start'){
        starts++;assert.equal(body.phoneConsent,false);assert.equal(body.replace,Boolean(link));
        const authUrl=new URL('https://oauth.telegram.org/auth');
        authUrl.search=new URLSearchParams({client_id:'123456',redirect_uri:origin+'/account.html?telegram=callback',response_type:'code',scope:'openid profile',state,nonce:'N'.repeat(43),code_challenge:'C'.repeat(43),code_challenge_method:'S256'}).toString();
        return json({ok:true,authorizationUrl:authUrl.href,expiresAt:new Date(Date.now()+120000).toISOString()});
      }
      if(body.action==='finish'){finishes++;assert.equal(body.code,code);assert.equal(body.state,state);link=fixtureLink;}
      if(body.action==='unlink'){unlinks++;assert.equal(body.confirm,true);link=null;}
      return json({ok:true,enabled:true,link});
    }
    unexpected.push(url.pathname);return route.abort();
  });
  const page=await context.newPage();
  const loc=s=>page.locator(s);
  const visible=s=>loc(s).waitFor({state:'visible',timeout:10000});
  const hidden=s=>loc(s).waitFor({state:'hidden',timeout:10000});
  const response=await page.goto(origin+'/account.html');
  assert.equal(response.status(),200);await visible('#guestAccountCard');await visible('#accountAuth');
  // Default profile registration requires terms; OTP/Telegram never mandatory.
  await loc('[data-auth-mode="register"]').click();
  assert.equal(await loc('#registerLegal input').isChecked(),false);
  await loc('#emailAuth input[name=email]').fill(user.email);
  await loc('#emailAuth input[name=password]').fill('synthetic_test_pw_123');
  await loc('#emailAuth button[type=submit]').click();
  assert.equal(signups,0);
  await loc('#registerLegal input').check();
  await loc('#emailAuth button[type=submit]').click();
  await page.waitForFunction(()=>document.querySelector('[data-auth-mode=login]')?.getAttribute('aria-pressed')==='true');
  assert.equal(signups,1);
  await loc('#emailAuth input[name=email]').fill(user.email);
  await loc('#emailAuth input[name=password]').fill('synthetic_test_pw_123');
  await loc('#emailAuth button[type=submit]').click();
  await visible('#playerProfileHero');await visible('#accountPolicy form');await visible('[data-telegram-link]');
  assert.equal(signins,1);
  assert.equal(await loc('#accountPolicy input[name=terms]').isChecked(),false);
  assert.equal(await loc('#accountTelegram input[type=checkbox], [data-telegram-verify-phone], [data-telegram-confirm-phone], [data-telegram-phone], [data-telegram-phone-consent]').count(),0);
  for(const lang of ['ru','en','ro']){
    await loc('#accountPolicy select').selectOption(lang);
    await loc('[data-telegram-lang]').selectOption(lang);
    assert.equal(await loc('#accountPolicy').getAttribute('lang'),lang);
    assert.match(await loc('[data-policy-document=terms]').getAttribute('href'),new RegExp('legal/'+lang+'\\.html#terms'));

    const destination=await loc('[data-telegram-privacy-link]').evaluate(a=>a.href);
    const legalPage=await context.newPage();
    try{
      assert.equal((await legalPage.goto(destination)).status(),200);
      assert.equal(await legalPage.locator('html').getAttribute('lang'),lang);
      assert.equal(new URL(legalPage.url()).hash,'#privacy');
      assert(await legalPage.locator('#telegram-privacy').isVisible());
      assert(await legalPage.locator('#telegram-phone').isVisible());
    }finally{await legalPage.close();}
    for(const width of [320,390,1280]){
      await page.setViewportSize({width,height:844});
      await visible('[data-telegram-link]');
      assert(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth));
      assert.equal(await loc('#accountTelegram input[type=checkbox], [data-telegram-verify-phone], [data-telegram-confirm-phone], [data-telegram-phone]').count(),0);
    }
  }
  await loc('#accountPolicy input[name=terms]').check();
  await loc('#accountPolicy button[type=submit]').click();
  await hidden('#accountPolicy form');assert.equal(acceptCalls,1);
  // Test CSP with a forbidden destination; no network handler may observe it.
  assert.equal(await page.evaluate(async()=>{try{await fetch('https://example.invalid/forbidden');return false;}catch{return true;}}),true);
  assert.equal(await loc('#accountTelegram input[type=checkbox], [data-telegram-verify-phone], [data-telegram-confirm-phone], [data-telegram-phone], [data-telegram-phone-consent]').count(),0);
  await Promise.all([page.waitForURL('https://oauth.telegram.org/**'),loc('[data-telegram-link]').click()]);
  assert.equal(starts,1);assert.equal(providerRequests.length,1);assert.equal(providerRequests[0].referrer,undefined);
  assert.equal(providerRequests[0].url.searchParams.get('redirect_uri'),origin+'/account.html?telegram=callback');
  assert.equal(providerRequests[0].url.searchParams.get('scope'),'openid profile');
  const returned=await page.goto(origin+'/account.html?telegram=callback&code='+code+'&state='+state);
  assert.equal(returned.status(),200);
  await visible('[data-telegram-unlink]');
  assert.equal(page.url(),origin+'/account.html');assert.equal(finishes,1);assert.equal(pkce,0);
  assert.equal(acceptCalls,1);assert.equal(await loc('[data-telegram-handle]').textContent(),'@preview_fixture_tg');
  assert.equal(await loc('#accountTelegram input[type=checkbox], [data-telegram-verify-phone], [data-telegram-confirm-phone], [data-telegram-phone]').count(),0);
  // Demonstrate the exact profile-only replacement too; no phone scope exists.
  await loc('[data-telegram-replace]').click();
  await Promise.all([page.waitForURL('https://oauth.telegram.org/**'),loc('[data-telegram-confirm-replace]').click()]);
  assert.equal(starts,2);assert.equal(providerRequests.length,2);
  assert.equal(providerRequests[1].url.searchParams.get('scope'),'openid profile');
  await page.goto(origin+'/account.html?telegram=callback&code='+code+'&state='+state);
  await visible('[data-telegram-unlink]');
  assert.equal(page.url(),origin+'/account.html');assert.equal(finishes,2);assert.equal(pkce,0);
  assert.equal(await loc('#accountTelegram input[type=checkbox], [data-telegram-verify-phone], [data-telegram-confirm-phone], [data-telegram-phone]').count(),0);
  assert.equal(acceptCalls,1);
  await loc('[data-telegram-unlink]').click();await loc('[data-telegram-confirm-unlink]').click();
  await visible('[data-telegram-link]');assert.equal(unlinks,1);
  await visible('#playerProfileHero');assert.equal(acceptCalls,1);
  // Actual SDK must not see a Telegram code even when history scrubbing fails.
  await context.addInitScript(() => {
    if(new URL(location.href).searchParams.get('telegram')==='callback'){
      history.replaceState=()=>{throw new Error('synthetic disabled history');};
    }
  });
  await page.goto(origin+'/account.html?telegram=callback&code='+code+'&state='+state).catch(()=>{});
  await page.waitForURL(origin+'/account.html');
  await visible('#playerProfileHero');
  assert.equal(finishes,2);assert.equal(pkce,0);
  for(const width of [320,1280]){
    await page.setViewportSize({width,height:844});
    await visible('#accountTelegram');
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth));
  }
  // Show that the omitted game route is a scoped 404, not production/fallback.
  const game=await page.goto(origin+'/games.html');assert.equal(game.status(),404);
  await visible('h1');assert.match(await loc('h1').textContent(),/Preview/);
  assert.deepEqual(unexpected,[]);
  assert(!authRequests.some(x=>x.includes('grant_type=pkce')));
  assert(telegramRequests.includes('status')&&telegramRequests.includes('finish'));
  console.log('PASS actual profile registration/terms RU EN RO, real bundled SDK synthetic password login, phone-free Telegram link/replace and exact callback scrub, no PKCE exchange, unlink, CSP and zero external traffic');
  await context.close();
}finally{await browser.close();await new Promise(r=>server.close(r));}
