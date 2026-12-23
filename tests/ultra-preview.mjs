import { isolatedBrowser } from './browser.mjs';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const [browser, shots] = process.argv.slice(2);
const temp = await mkdtemp(join(tmpdir(),'dragos-demo-check-'));
const pages = ['index','account','friends','links','games','tic-tac-toe','button','pixel','chess','posts','chats'];
let server;
try {
  if (shots) await mkdir(shots, {recursive:true});
  execFileSync(process.execPath,['preview/demo-build.mjs',temp]);
  server=spawn(process.execPath,['preview/demo-serve.mjs',temp,'0'],{stdio:['ignore','pipe','inherit']});
  const [data]=await Promise.race([once(server.stdout,'data'),once(server,'exit').then(()=>{throw Error('demo server stopped')})]);
  const base=data.toString().match(/http:\/\/127\.0\.0\.1:\d+\//)?.[0];
  assert.ok(base);
  await isolatedBrowser(browser,async page=>{
    page.setDefaultTimeout(5000);
    const issues=[];
    page.on('pageerror',e=>issues.push(e.name));
    page.on('console',m=>{if(m.type()==='error')issues.push(m.text().slice(0,100))});
    page.on('request',r=>{if(!r.url().startsWith(base))issues.push('external request')});
    page.on('response',r=>{if(!r.ok())issues.push(new URL(r.url()).pathname)});
    await page.emulateMedia({reducedMotion:'reduce'});
    for (const name of pages) {
      const response=await page.goto(base+name+'.html');
      assert.match(response.headers()['content-security-policy'],/connect-src 'none'/);
      await page.locator('[data-demo-banner]').waitFor();
      await page.locator('.account-entry').filter({hasText:'@demo'}).waitFor();
      await page.keyboard.press('Tab');
      assert.equal(await page.evaluate(()=>document.activeElement.classList.contains('dsv-skip-link')),true,name+' skip link');
      await page.keyboard.press('Enter');
      await page.evaluate(()=>window.scrollTo(0,0));
      for (const width of [320,360,390,768,1280,1440]) {
        await page.setViewportSize({width,height:844});
        const info=await page.evaluate(()=>{
          const nav=[...document.querySelectorAll('.site-navigation nav a')];
          const rects=nav.map(a=>a.getBoundingClientRect());
          return {
            nav:nav.map(a=>a.getAttribute('href')).sort(),
            overflow:document.documentElement.scrollWidth-innerWidth,
            overlap:rects.some((a,i)=>rects.slice(i+1).some(b=>Math.min(a.right,b.right)>Math.max(a.left,b.left)+1 &&
              Math.min(a.bottom,b.bottom)>Math.max(a.top,b.top)+1)),
            offscreen:rects.some(a=>a.width<1 || a.left< -1 || a.right>innerWidth+1)
          };
        });
        assert.deepEqual(info.nav,['chats.html','friends.html','games.html','index.html','links.html','posts.html'],name);
        if(info.overflow>0||info.overlap||info.offscreen)issues.push({name,width,info});
        if(shots && [390,1280].includes(width)) {
          await page.evaluate(()=>{document.activeElement.blur();window.scrollTo(0,0)});
          await page.screenshot({path:join(shots,name+'-'+width+'.png'),animations:'disabled'});
        }
      }
    }
    await page.addInitScript(()=>Object.defineProperty(navigator,'language',{value:'ru'}));
    await page.goto(base+'chess.html');
    await page.locator('#chessProfiles input').first().fill('local_demo');
    await page.locator('#chessProfiles button').filter({hasText:'Сохранить'}).first().click();
    await page.locator('#chessAccount').filter({hasText:'Имя сохранено'}).waitFor();
    await page.reload();
    await page.locator('#chessProfiles input:enabled').first().waitFor();
    assert.equal(await page.inputValue('#chesscomHandle'),'local_demo');
    assert.equal(await page.locator('#chessProfiles button[type=submit]:visible').count(),0);
    await page.goto(base+'chats.html');
    await page.locator('.chat-answer').first().click();
    await page.fill('#chatSend textarea','Мой ответ @demo');
    await page.click('#chatSend [type="submit"]');
    // Since 4.2.6 a self-mention keeps the author's colour and the mention label.
    const own=page.locator('#chatMessages .chat-mine').filter({hasText:'Мой ответ @demo'});
    await own.locator('.chat-parent').waitFor();
    await own.locator('.chat-personal').filter({hasText:'Тебя упомянули'}).waitFor();
    assert.equal(await own.evaluate(el=>el.classList.contains('for-me')),false);
    await page.locator('#chatRooms button').nth(1).click();
    await page.locator('#chatMessages').filter({hasText:'Тестовая комната легенд'}).waitFor();
    assert.ok(await page.locator('#chatReply').isHidden());
    await page.goto(base+'friends.html');
    await page.locator('#friendsList').filter({hasText:'@luna'}).waitFor();
    await page.setViewportSize({width:320,height:800});
    await page.waitForSelector('#friendAlertCount:text-is("2")');
    await page.click('#friendAlerts');
    await page.waitForSelector('#friendInboxList li.unread');
    await page.click('#friendPreferenceTitle');
    await page.locator('#notifyFriends:enabled').waitFor();
    await page.uncheck('#notifyFriends');
    await page.click('#friendPreferenceSave');
    await page.locator('#friendPreferenceStatus').filter({hasText:'Настройки сохранены'}).waitFor();
    assert.ok(await page.locator('#friendInbox').evaluate(d=>d.scrollWidth<=d.clientWidth));
    if(shots) await page.screenshot({path:join(shots,'inbox-320.png')});
    await page.locator('#friendInboxList button').filter({hasText:'@orion'}).click();
    await page.waitForSelector('#friendAlertCount:text-is("1")');
    await page.click('#friendAlerts');
    await page.click('#friendReadAll');
    await page.waitForSelector('#friendInboxStatus:text-is("Всё прочитано.")');
    await page.keyboard.press('Escape');
    await page.click('[data-friends-filter="all"]');
    await page.locator('#friendsList button').filter({hasText:'Профиль'}).first().click();
    await page.click('#profileBlockButton');
    await page.click('#profileBlockButton');
    await page.waitForSelector('#friendBlocksResult:text-is("Контакт заблокирован.")');
    await page.waitForSelector('#countFriends:text-is("0")');
    await page.click('#friendBlocksOpen');
    await page.locator('#friendBlocksList').filter({hasText:'@luna'}).waitFor();
    await page.click('#friendBlocksList button');
    await page.click('#friendBlocksList button');
    await page.waitForSelector('#friendBlocksResult:text-is("Твоя блокировка снята.")');
    await page.locator('#friendsList').filter({hasText:'@luna'}).waitFor();
    await page.fill('#userSearchInput','@pixel');
    await page.click('#userSearchSubmit');
    await page.locator('#userSearchResults button').filter({hasText:'Добавить'}).click();
    await page.locator('#outgoingRequestsList').filter({hasText:'@pixel'}).waitFor();
    await page.locator('#incomingRequestsList button').filter({hasText:'Принять'}).click();
    await page.locator('#friendsList').filter({hasText:'@orion'}).waitFor();
    await page.setViewportSize({width:320,height:800});
    await page.locator('#incomingGameInvites button').filter({hasText:'Принять'}).click();
    await page.waitForSelector('#friendRoom[open] [data-cell="4"][data-value="X"]');
    await page.click('#friendRoomClose');
    await page.locator('#incomingGameInvites button').filter({hasText:'Открыть партию'}).click();
    await page.waitForSelector('#friendRoomBoard [data-cell="4"][data-value="X"]');
    await page.click('#friendRoomBoard [data-cell="0"]');
    await page.waitForSelector('#friendRoomBoard [data-cell="0"][data-value="O"]');
    assert.ok(await page.locator('#friendRoom').evaluate(d=>d.scrollWidth<=d.clientWidth));
    if(shots) await page.screenshot({path:join(shots,'private-game-320.png')});
    await page.keyboard.press('Escape');
    await page.locator('#friendRoom').waitFor({state:'hidden'});
    assert.deepEqual(issues,[]);
    console.log('PASS',pages.length,'pages × 6 widths; navigation, skip link, reduced motion, demo isolation and Friends actions');
  });
} finally {
  if(server?.exitCode===null){ const exit=once(server,'exit'); server.kill(); await exit; }
  // Only the fresh scratch build of this test is disposable.
  await rm(temp,{recursive:true,force:true});
}
