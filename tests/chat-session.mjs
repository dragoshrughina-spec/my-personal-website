// Both SDKs and HTTP responses are fixtures.
import assert from 'node:assert/strict';
import { isolatedBrowser } from './browser.mjs';
import { installChat, base } from './fixtures/local-chat.mjs';
await isolatedBrowser(process.argv[2], async page=>{
  const errors = await installChat(page);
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
