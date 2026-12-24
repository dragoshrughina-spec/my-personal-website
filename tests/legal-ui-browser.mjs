// Source entry points with local synthetic Auth. No remote SDK, credentials, provider request or live database.
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import assert from 'node:assert/strict';
const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH||'playwright');
const root=fileURLToPath(new URL('../',import.meta.url)), ok=/^\/(?:(?:index|account|friends)\.html|legal\/(?:ru|en|ro)\.html|(?:css|js)\/[\w-]+\.(?:css|js)|(?:favicon|icon-192)\.(?:ico|png))$/;
const types={js:'text/javascript',css:'text/css',html:'text/html',ico:'image/x-icon',png:'image/png'};
const auth="const calls=window.fixtureCalls=[];const stub=n=>async()=>{calls.push(n);return {data:{session:null},error:null};};export const client={auth:{onAuthStateChange(fn){queueMicrotask(()=>fn('INITIAL_SESSION',null));return {data:{subscription:{unsubscribe(){}}}}},getSession:async()=>({data:{session:null}}),signInWithPassword:stub('login'),resetPasswordForEmail:stub('reset'),signUp:stub('register'),signInWithOAuth:stub('oauth')},rpc:async()=>({data:null,error:null})};";
const server=createServer(async(req,res)=>{
 const name=new URL(req.url,'http://localhost').pathname;
 if(!ok.test(name))return res.writeHead(404).end();
 try{
 const body=name==='/js/community-session.js'?auth:name==='/js/site-settings.js'?'export {};':await readFile(root+name.slice(1));
 res.writeHead(200,{'content-type':types[name.split('.').pop()]+';charset=utf-8'}).end(body);
 }catch{res.writeHead(404).end();}
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const origin='http://127.0.0.1:'+server.address().port;
let browser;
try{
 browser=await chromium.launch({headless:true,executablePath:process.argv[2]});
 for(const [width,locale,lang] of [[320,'ru-RU','ru'],[390,'en-US','en'],[390,'ru-RU','ru'],[1280,'ru-RU','ru']]){
 const ctx=await browser.newContext({locale,viewport:{width,height:850},serviceWorkers:'block'});
 await ctx.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
 const p=await ctx.newPage();
 await p.goto(origin+'/index.html');
 const footer=p.locator('footer'), note=footer.locator('[data-storage-notice]');
 await note.waitFor();assert(await footer.locator('.dsv-footer-copy').evaluate(e=>e.compareDocumentPosition(e.parentElement.querySelector('.legal-links'))&Node.DOCUMENT_POSITION_FOLLOWING));
 assert.equal(await footer.locator('[data-legal-section="privacy"]').getAttribute('href'),'legal/'+lang+'.html#privacy');
 assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
 assert.equal(await p.evaluate(()=>localStorage.getItem('dsv-storage-notice-v1')),null);
 if(width===320&&process.env.LEGAL_SCREENSHOT_DIR)await footer.screenshot({path:join(process.env.LEGAL_SCREENSHOT_DIR,'footer-320-ru.png'),animations:'disabled'});
 await note.locator('a').click();assert.equal(new URL(p.url()).hash,'#storage');
 await p.locator('a[lang="ro"]').click();assert.equal(await p.locator('html').getAttribute('lang'),'ro');
 for(const section of ['privacy','terms','storage'])assert.equal(await p.locator('#'+section+' h2').count(),1);
 assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
 await p.goto(origin+'/index.html');await note.locator('button').click();await p.reload();assert(await note.isHidden());
 await p.goto(origin+'/account.html');await p.locator('#accountAuth').waitFor();
 const f=p.locator('#emailAuth'),check=f.locator('[name=terms]');
 await p.locator('[data-auth-mode=register]').click();
 assert(await check.isVisible());assert(!(await check.isChecked()));
 const action=f.locator('button[type=submit]');
 const inspect=()=>action.evaluate(el=>{
   const range=document.createRange();range.selectNodeContents(el);
   const text=range.getBoundingClientRect(), button=el.getBoundingClientRect(), css=getComputedStyle(el);
   return {lines:range.getClientRects().length,contained:text.left>=button.left+parseFloat(css.borderLeftWidth)-.5&&text.right<=button.right-parseFloat(css.borderRightWidth)+.5,
     viewport:button.left>=0&&button.right<=innerWidth&&document.documentElement.scrollWidth<=innerWidth};
 });
 const checkAction=async label=>{
   const result=await inspect();
   assert.equal(result.lines,1,'Registration action must stay on one line: '+label);
   assert.equal(result.contained,true,'Registration action text fits without clipping: '+label);
   assert.equal(result.viewport,true,'Registration stays in viewport: '+label);
 };
 await checkAction(width+'/'+lang+' default fonts');
 if(width<=390){
   for(const stack of ['Arial, sans-serif','system-ui, sans-serif','monospace']){
     // The original stack is restored for screenshot and interaction checks.
     await action.evaluate((el,font)=>el.style.setProperty('font-family',font,'important'),stack);
     await checkAction(width+'/'+lang+' '+stack);
   }
   await action.evaluate(el=>el.style.removeProperty('font-family'));
 }
 if(width===320&&process.env.LEGAL_SCREENSHOT_DIR)await p.locator('#accountAuth').screenshot({path:join(process.env.LEGAL_SCREENSHOT_DIR,'registration-320-ru.png'),animations:'disabled'});
 await f.locator('[name=email]').fill('fixture@example.invalid');await f.locator('[name=password]').fill('fixture-only-42');
 await f.locator('button[type=submit]').click();assert.deepEqual(await p.evaluate(()=>window.fixtureCalls),[]);
 await check.check();await f.locator('button[type=submit]').click();await p.waitForFunction(()=>window.fixtureCalls.includes('register'));
 await p.locator('[data-auth-mode=reset]').click();assert(await check.isDisabled());await f.locator('button[type=submit]').click();
 await p.waitForFunction(()=>window.fixtureCalls.includes('reset'));await p.locator('[data-auth-mode=login]').click();assert(await check.isDisabled());
 await f.locator('[name=password]').fill('fixture-only-42');await f.locator('button[type=submit]').click();await p.waitForFunction(()=>window.fixtureCalls.includes('login'));
 await p.locator('#googleSignIn').click();const oauth=p.locator('#oauthLegal');await oauth.waitFor();
 assert.equal(await oauth.locator('[name=terms]').count(),0,'Signing in must not require repeated terms acceptance before a verified account exists');
 await oauth.locator('[data-oauth-cancel]').click();assert(await oauth.isHidden());
 await p.locator('#googleSignIn').click();await oauth.locator('button[type=submit]').click();await p.waitForFunction(()=>window.fixtureCalls.includes('oauth'));
 await ctx.close();console.log('PASS legal entry, guest, reload, form and OAuth gates '+width+'/'+lang);
 }
 const blocked=await browser.newContext();await blocked.addInitScript(()=>Object.defineProperty(window,'localStorage',{get(){throw new DOMException('Disabled','SecurityError');}}));
 await blocked.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
 const bp=await blocked.newPage();await bp.goto(origin+'/index.html');await bp.locator('[data-storage-notice] button').click();assert(await bp.locator('[data-storage-notice]').isHidden());await bp.reload();await bp.locator('[data-storage-notice]').waitFor();await blocked.close();console.log('PASS storage denied: dismiss for current page; no gate');
 const c=await browser.newContext({javaScriptEnabled:false});const p=await c.newPage();
 await c.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
 await p.goto(origin+'/legal/en.html#privacy');assert(await p.locator('h1').isVisible());
 for(const lang of ['ru','en','ro']){
   for(const width of [320,390,1280]){
     await p.setViewportSize({width,height:800});
     await p.goto(origin+'/legal/'+lang+'.html#telegram-privacy');
     for(const id of ['telegram-privacy','telegram-phone','telegram-terms']){
       assert.equal(await p.locator('#'+id).count(),1);
       assert(await p.locator('#'+id).isVisible());
     }
     assert(await p.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),lang+'/'+width+' legal text overflow');
     await p.locator('#telegram-terms + p a[href="#telegram-privacy"]').click();
     assert.equal(new URL(p.url()).hash,'#telegram-privacy');
   }
 }
 await c.close();
 console.log('PASS legal disclosures and Telegram deep links without JavaScript, RU/EN/RO at 320/390/1280');
}finally{await browser?.close();await new Promise(resolve=>server.close(resolve));}
