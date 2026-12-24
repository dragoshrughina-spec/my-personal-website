// Local browser acceptance only. Does not open the published site or use any cloud credentials.
// node tests/v425-guest-locale-acceptance.mjs /path/to/pglite/dist/index.js [/path/to/chromium]
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {resolve,sep,extname} from 'node:path';
import {startPreview} from '../preview/multiplayer.mjs';

const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright');
const root=fileURLToPath(new URL('../',import.meta.url));
const errors=[];
async function check(name,fn) {
  try { await fn(); console.log('PASS',name); }
  catch (e) { errors.push(name); console.error('FAIL',name, String(e.message).split('\n')[0]); }
}

const preview=await startPreview({engine:process.argv[2],port:0});
const {origin,invitations}=preview;
let b;
try {
  b=await chromium.launch({headless:true,executablePath:process.argv[3]});
  const newCtx=async()=>{
    const ctx=await b.newContext({locale:'en-US',serviceWorkers:'block',viewport:{width:390,height:844}});
    await ctx.route('**/*',route=>new URL(route.request().url()).origin===origin ? route.continue() : route.abort());
    return ctx;
  };
  const login=async(p,player)=>{
    await p.fill('input[name=code]',invitations[player]);
    await p.locator('form button').click();
    await p.waitForURL(u=>u.pathname!=='/login');
  };
  const hostCtx=await newCtx(), host=await hostCtx.newPage();
  await hostCtx.grantPermissions(['clipboard-read','clipboard-write'],{origin});
  await host.goto(origin); await login(host,'alice');
  for (const [game,who,page,prefix,create,copy] of [
    ['xo','bobby','friends.html','xo','#xoCreateCodeBtn','#xoCopyLinkBtn'],
    ['battleship','carol','battleship.html','sea','#seaCreateCode','#seaCopyLink']]) {
    await host.goto(origin+'/'+page);
    await host.click(create); await host.waitForSelector('#'+prefix+'CodeWait:not([hidden])');
    const id=await host.evaluate(g=>JSON.parse(sessionStorage.getItem('dragos.gameRoom.v1.'+g)).roomId,game);
    const digits=(await host.textContent('#'+prefix+'RoomCode')).trim();
    await host.click(copy);
    const url=new URL(await host.evaluate(()=>navigator.clipboard.readText()));
    assert.equal(url.origin,origin); assert.equal(url.hash,'#join='+game+'.'+id+'.'+digits);
    const ctx=await newCtx(), guest=await ctx.newPage();
    try {
      await guest.goto(url.href); await login(guest,who);
      const confirm=guest.locator('#'+prefix+'JoinConfirm');
      await check(game+' fresh user: one link -> login -> exact confirmation',async()=>{
        await confirm.waitFor({state:'visible',timeout:3500});
        assert.equal(new URL(guest.url()).origin,origin);
      });
      // Diagnostic fallback is explicitly not credited to the one-open criterion.
      if (!await confirm.isVisible()) await guest.goto(url.href);
      await confirm.waitFor({state:'visible'});
      const status=()=>host.evaluate(async ([game,id])=>{
        const {client}=await import('/js/community-session.js');
        return (await client.rpc('game_room',{p_action:'get',p_game:game,p_room:id})).data?.status;
      },[game,id]);
      await check(game+' requires explicit consent; fragment removed',async()=>{
        assert.equal(await status(),'waiting'); assert.equal(new URL(guest.url()).hash,'');
      });
      await guest.click('#'+prefix+'JoinConfirmBtn');
      const gamePath=game==='xo'?'/tic-tac-toe.html':'/battleship.html';
      await guest.waitForURL(origin+gamePath+'?room='+id);
      await guest.waitForSelector(game==='xo'?'#netBoard button':'#placement');
      await check(game+' confirmed guest entered original room',async()=>{
        const current=new URL(guest.url());
        assert.equal(current.pathname,gamePath);
        assert.equal(current.searchParams.get('room'),id); assert.equal(current.origin,origin);
        assert.notEqual(await status(),'waiting');
      });
    } finally {await ctx.close();}
  }
  await hostCtx.close();

  // Actual repository HTML, not the special QA adapter which replaces navigation.
  // All resources are intercepted locally, including external provider endpoints.
  const assetOrigin='http://project.fixture.test';
  for(const locale of ['en-US','ru-RU']) {
    const ctx=await b.newContext({locale,serviceWorkers:'block',viewport:{width:390,height:844}});
    await ctx.route('**/*',async route=>{
      const u=new URL(route.request().url());
      if (u.origin!==assetOrigin) return route.abort();
      const path=resolve(root,'.'+u.pathname);
      if (!path.startsWith(resolve(root)+sep)) return route.abort();
      const mime={'.html':'text/html; charset=utf-8','.js':'application/javascript','.css':'text/css','.png':'image/png','.ico':'image/x-icon','.json':'application/json'}[extname(path)];
      if (!mime) return route.abort();
      try { await route.fulfill({contentType:mime,body:await readFile(path)}); } catch { await route.fulfill({status:404,body:''}); }
    });
    const p=await ctx.newPage(),en=locale==='en-US';
    for(const page of ['index','account','links','button','chats','pixel']) {
      await p.goto(assetOrigin+'/'+page+'.html',{waitUntil:'load'});
      await check(locale+' '+page+' repository chrome',async()=>{
        const nav=p.locator('.site-navigation nav a');
        assert.ok(await nav.count(),'missing navigation');
        const label=(await nav.allTextContents()).join(' ').trim();
        assert.ok(label,'empty navigation');
        assert.ok(en ? !/[А-Яа-яЁё]/u.test(label) : /[А-Яа-яЁё]/u.test(label),'unexpected navigation language: '+label);
        assert.equal(await p.locator('html').getAttribute('lang'),en?'en':'ru','document language mismatch');
      });
    }
    await ctx.close();
  }
} finally {await b?.close(); await preview.close();}
console.log(errors.length+' acceptance failures');
if(errors.length)process.exitCode=1;
