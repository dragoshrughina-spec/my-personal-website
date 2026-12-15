// Only application JS, CSS and HTML run here. Both SDKs and HTTP responses are fixtures.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { isolatedBrowser } from './browser.mjs';

const base='http://127.0.0.1:8966/';
const auth=`
  let user, observer;
  window.sign=id=>{
    user=id;
    observer(id?'SIGNED_IN':'SIGNED_OUT',id?{user:{id}}:null);
  };
  export const client={auth:{
    onAuthStateChange(fn){observer=fn;window.sign('alice');return {};},
    async getSession(){
      if(window.delayAuth) {
        window.delayAuth=false;
        await new Promise(resolve=>window.finishAuth=resolve);
      }
      return {data:{session:user?{user:{id:user},access_token:user}:null}};
    }
  }};
`;
const sdk=`export const getAuth=()=>({}),initializeApp=()=>({}),onAuthStateChanged=(_,fn)=>fn(null);`;
const chats=(await readFile('js/chats.js','utf8'))
  .replaceAll(/https:\/\/www\.gstatic\.com\/firebasejs\/[^']+/g,'./mock-firebase.js')
  .replace(/const endpoint = '[^']+';/,"const endpoint = '"+base+"api';");
const html=(await readFile('chats.html','utf8'))
  .replace(/<link[^>]+(?:https?:|rel="(?:manifest|icon|apple-touch-icon)")[^>]*>/g,'')
  .replace(/<script[^>]+src="js\/(?:site-settings|account-indicator)[^>]*><\/script>/g,'');
await isolatedBrowser(process.argv[2], async page=>{
  page.setDefaultTimeout(5000);
  const errors=[];
  page.on('pageerror',err=>errors.push(err.message));
  await page.route('**/*',async route=>{
    const url=new URL(route.request().url());
    const name=url.pathname.slice(1);
    if(url.origin+'/'!==base) {errors.push('external resource');return route.abort();}
    if(name==='chats.html')return route.fulfill({contentType:'text/html',body:html});
    if(/^css\/[\w.-]+\.css$/.test(name))return route.fulfill({path:name});
    const fixture=({'js/chats.js':chats,'js/community-session.js':auth,'js/mock-firebase.js':sdk})[name];
    if(fixture)return route.fulfill({body:fixture,contentType:'text/javascript'});
    if(['js/social-locale.js','js/chat-identity.js'].includes(name))return route.fulfill({path:name});
    errors.push(name);
    return route.abort();
  });
  await page.addInitScript(()=>{
    window.sends=[];
    window.fetch=async(url,init)=>{
      if (url.hostname!=='127.0.0.1') throw Error('unexpected origin');
      const room=url.searchParams.get('room');
      const owner=init.headers.get('Authorization')?.split(' ')[1];
      const first=owner==='alice';
      if(room==='access') return Response.json({legend:first,verified:true,application:'approved'});
      if(init.method==='POST') {
        window.sends.push({owner,room,body:JSON.parse(init.body)});
        if(window.holdPost) await new Promise(r=>window.finishPost=r);
        return Response.json({sent:true});
      }
      if(room==='legend' && window.holdRead) await new Promise(r=>window.finishRead=r);
      if(room==='legend' && window.denied) return Response.json({}, {status:404});
      return Response.json({messages:[{id:'12345678-1234-4234-8234-123456789012',author_name:'Test',
        author_username:'alice',created_at:new Date().toISOString(),body:room==='legend'?'private text':'public text'}]});
    };
  });
  await page.setViewportSize({width:360,height:800});
  await page.goto(base+'chats.html');
  const member=page.locator('#chatRooms button').nth(1);
  const draft=page.locator('textarea');
  const send=page.locator('#chatSend [type="submit"]');
  const feed=page.locator('#chatMessages');
  const contains=text=>feed.filter({hasText:text}).waitFor();
  await member.click();
  await contains('private text');
  await draft.fill('private draft');
  await page.evaluate(()=>window.delayAuth=true);
  await send.click();
  await page.waitForFunction(()=>!!window.finishAuth);
  await page.evaluate(()=>{window.sign('bob');window.finishAuth();});
  await contains('public text');
  assert.equal(await draft.inputValue(),'');
  assert.equal(await member.count(),0);
  await draft.fill('new draft');
  assert.deepEqual(await page.evaluate(()=>window.sends),[]);
  await page.evaluate(()=>window.holdPost=true);
  await send.click();
  await page.waitForFunction(()=>!!window.finishPost);
  await page.evaluate(()=>window.sign('alice'));
  await member.waitFor();
  await draft.fill('alice text');
  await page.evaluate(()=>window.finishPost());
  await page.evaluate(()=>new Promise(requestAnimationFrame));
  assert.equal(await draft.inputValue(),'alice text');
  assert.deepEqual(await page.evaluate(()=>window.sends),[{owner:'bob',room:'public',body:{text:'new draft'}}]);
  await page.evaluate(()=>window.holdRead=true);
  await member.click();
  assert.equal(await draft.inputValue(),'');
  await page.waitForFunction(()=>!!window.finishRead);
  await page.evaluate(()=>{window.sign(null);window.finishRead();window.holdRead=false;});
  await contains('public text');
  assert.doesNotMatch(await feed.textContent(),/private/);
  assert.equal(await draft.isVisible(),false);
  await page.evaluate(()=>window.sign('alice'));
  await member.click();
  await contains('private text');
  await page.evaluate(()=>window.denied=true);
  await member.click();
  await contains('public text');
  assert.equal(await member.count(),0);
  assert.deepEqual(errors,[]);
  console.log('PASS chat: no cross-identity send, isolated drafts, delayed POST/legend response, logout, revocation on mobile');
});
