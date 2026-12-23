// node tests/preview-mobile-links.mjs PGLITE_MODULE webkit|chromium BROWSER_EXECUTABLE
// Real browser + three disposable SQL databases. No external service or credential.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {randomUUID} from 'node:crypto';
import {startPreview} from '../preview/multiplayer.mjs';

const [engine,kind,executablePath]=process.argv.slice(2);
assert.ok(['chromium','webkit'].includes(kind));
const pw=createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright');
const browser=await pw[kind].launch({executablePath});
const rpc=(page,args)=>page.evaluate(async a=>{
  const {client}=await import('/js/community-session.js');
  return (await client.rpc('game_room',a)).data;
},args);

try {
  for(const [game,path,confirm,expected] of [
    ['xo','friends','#xoJoinConfirmBtn','playing'],
    ['battleship','battleship','#seaJoinConfirmBtn','placing'],
    ['chess','chess','#chessAccept','playing']
  ]) {
    const {origin,invitations,close}=await startPreview({engine,port:0});
    const contexts=[];
    try {
      async function actor(){
        const ctx=await browser.newContext({isMobile:true,hasTouch:true,viewport:{width:390,height:844},serviceWorkers:'block'});
        contexts.push(ctx);
        await ctx.route(url=>url.origin!==origin,route=>route.abort());
        return ctx.newPage();
      }
      async function login(page,who,url,destination) {
        await page.goto(url);
        await page.fill('[name=code]',invitations[who]);
        await page.click('form button');
        await page.waitForURL(origin+'/'+destination+'.html');
      }
      const host=await actor(),guest=await actor();
      await login(host,'alice',origin,'friends');
      const room=await rpc(host,{p_action:'create',p_game:game,p_request:randomUUID()});
      assert.match(room.code,/^[0-9]{6}$/);
      // Hold the real bootstrap request on the guest page. The module and auth
      // subscription must be usable before bootstrap resolves; no poll-and-retry
      // in the application can satisfy this assertion. Never synthesize a response.
      await guest.addInitScript(()=>{
        const fetchNative=window.fetch.bind(window);
        let release;
        const gate=new Promise(resolve=>{release=resolve;});
        window.fetch=async(input,init)=>{
          if(typeof input==='string' && new URL(input,location.href).pathname==='/api/me'){
            window.releasePreviewBootstrap=release;
            await gate;
          }
          return fetchNative(input,init);
        };
      });
      await login(guest,'bobby',origin+'/'+path+'.html#join='+game+'.'+room.roomId+'.'+room.code,path);
      await guest.bringToFront();
      await guest.waitForFunction(()=>typeof window.releasePreviewBootstrap==='function');
      await guest.evaluate(()=>{
        window.testClientReady=false;
        import('/js/community-session.js').then(({client})=>{
          window.testClientReady=typeof client?.auth?.getSession==='function';
        });
      });
      try { await guest.waitForFunction(()=>window.testClientReady,null,{timeout:5000}); }
      finally { await guest.evaluate(()=>window.releasePreviewBootstrap()); }
      await guest.locator(confirm).waitFor();
      assert.equal(new URL(guest.url()).hash,'');
      const current=()=>rpc(host,{p_action:'get',p_game:game,p_room:room.roomId});
      assert.equal((await current()).status,'waiting');
      await guest.locator(confirm).tap();
      await host.waitForFunction(async({game,id,expected})=>{
        const {client}=await import('/js/community-session.js');
        const {data}=await client.rpc('game_room',{p_action:'get',p_game:game,p_room:id});
        return data?.status===expected;
      },{game,id:room.roomId,expected});
      console.log('PASS '+kind+': '+game+' mobile link + delayed auth + explicit tap → '+expected);
    } finally {
      await Promise.all(contexts.map(ctx=>ctx.close()));
      await close();
    }
  }
} finally { await browser.close(); }
